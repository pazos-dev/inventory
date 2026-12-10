import { AsyncLocalStorage } from 'node:async_hooks';
import type { CompanyId } from '@pazos-dev/inventory-core';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

import { CompanyScopeError } from './company-scope-error.js';
import { ExclusiveWindowUnavailableError } from './exclusive-window-unavailable-error.js';
import { SnapshotUnavailableError } from './snapshot-unavailable-error.js';

type OpenTransaction = {
  readonly client: PoolClient;
  readonly isolation: 'snapshot' | undefined;
  readonly exclusive: boolean;
  readonly company: CompanyId | null;
  /** La ventana de empresa que esta transaccion ya tomo: se toma una sola vez y no se repite. */
  window: 'none' | 'shared' | 'exclusive';
};

/**
 * Canal de acceso a Postgres del adaptador.
 *
 * Los puertos del motor no reciben un handle de transaccion, asi que el cliente activo viaja por
 * `AsyncLocalStorage`: un repositorio consulta la sesion y queda adentro de la transaccion que
 * abrio `PgUnitOfWork`, sin tocar el contrato de los puertos. Cada transaccion tiene su propio
 * cliente, asi que dos corridas concurrentes no se ven entre si.
 *
 * La empresa es del alcance, no del pedido: la sesion la lleva y la fija en la base con `set local` al
 * abrir la transaccion. Sin empresa la sesion es de sistema —la unica que puede enumerar empresas para
 * reconstruirlas— y ninguna escritura la acepta.
 */
export class PgSession {
  readonly #pool: Pool;
  readonly #company: CompanyId | null;
  readonly #open = new AsyncLocalStorage<OpenTransaction>();

  constructor(pool: Pool, company: CompanyId | null = null) {
    this.#pool = pool;
    this.#company = company;
  }

  /** La empresa del alcance en curso: la de la transaccion abierta o la de la instancia. */
  get company(): CompanyId | null {
    const open = this.#open.getStore();

    return open === undefined ? this.#company : open.company;
  }

  /**
   * La empresa que necesita una fila para tener duena.
   *
   * Una sesion de sistema no escribe: la reconstruccion global lo hace empresa por empresa, cada una
   * con su alcance. Escribir sin empresa seria escribir una fila que no es de nadie.
   */
  requireCompany(): CompanyId {
    const company = this.company;

    if (company === null) {
      throw CompanyScopeError.required();
    }

    return company;
  }

  /**
   * Si la transaccion en curso tiene la ventana de su empresa en exclusiva: la de una reconstruccion.
   *
   * Lo consulta quien necesita la garantia gruesa —el bloqueo de tabla— solo cuando no la tiene, que es
   * el caso de una llamada suelta dentro de la transaccion de otro.
   */
  get exclusive(): boolean {
    return this.#open.getStore()?.exclusive === true;
  }

  /** Si hay una transaccion abierta en esta pila, sea de quien sea. */
  get inTransaction(): boolean {
    return this.#open.getStore() !== undefined;
  }

  /**
   * Consulta el canal.
   *
   * Fuera de una transaccion abre una corta: el aislamiento por empresa vive en `app.company_id`, y
   * esa variable dura lo que dura la transaccion. Leer por el pool sin ella no devolveria nada —y lo
   * peor, devolveria nada en silencio—, asi que una lectura suelta paga un `begin`/`commit` y la
   * politica se aplica igual que adentro de una unidad de trabajo.
   */
  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    const open = this.#open.getStore();

    if (open === undefined) {
      return this.transaction(undefined, () => this.query<R>(text, values));
    }

    const { client } = open;

    return values === undefined ? client.query<R>(text) : client.query<R>(text, values);
  }

  /**
   * `snapshot` es `repeatable read`: la foto fija que la reconstruccion de existencias necesita.
   * El `finally` devuelve el cliente al pool aunque el `commit` falle, o el pool se queda sin
   * conexiones despues de unos cuantos errores.
   *
   * Una transaccion anidada se une a la de afuera: no hay handle que pasar por el puerto, asi que dos
   * transacciones en la misma pila serian dos bases distintas para el mismo trabajo. Si la de afuera
   * ya es `snapshot`, la de adentro lo hereda; si no lo es y la de adentro lo pide, no hay forma de
   * darselo y el pedido falla en vez de resolverse en silencio. Lo mismo vale para `exclusive` y para
   * la empresa: una transaccion abierta ya fijo su alcance y no lo puede cambiar por dentro.
   *
   * La ventana exclusiva de una empresa se toma en la sesion —no en la transaccion— y antes del
   * `begin`, porque pedirla adentro llegaria tarde: el pedido es un `SELECT` y en `repeatable read` el
   * primer `SELECT` fija la foto, asi que la foto quedaria tomada antes de que el registro en vuelo
   * commitee y la reconstruccion lo esperaria sin verlo. Se suelta en el `finally`, que es lo unico
   * que impide que la conexion vuelva al pool con la ventana de esa empresa puesta.
   */
  async transaction<T>(
    isolation: 'snapshot' | undefined,
    work: () => Promise<T>,
    exclusive = false,
    company?: CompanyId,
  ): Promise<T> {
    const open = this.#open.getStore();

    if (open !== undefined) {
      if (isolation === 'snapshot' && open.isolation !== 'snapshot') {
        throw new SnapshotUnavailableError();
      }

      if (exclusive && !open.exclusive) {
        throw new ExclusiveWindowUnavailableError();
      }

      if (company !== undefined && !sameCompany(company, open.company)) {
        throw CompanyScopeError.cannotBeRescoped(open.company?.value ?? null, company.value, true);
      }

      return work();
    }

    // Solo una sesion de sistema acota una transaccion: es como la reconstruccion global recorre las
    // empresas. Una ya acotada no cambia de empresa, ni siquiera por dentro de su propio adaptador:
    // el alcance se entrega al armar el motor, y si se pudiera reclamar aca volveria a ser un dato
    // que se declara en cada llamada.
    const scope = company === undefined ? this.#company : company;

    if (this.#company !== null && scope !== null && !sameCompany(scope, this.#company)) {
      throw CompanyScopeError.cannotBeRescoped(this.#company.value, scope.value);
    }

    const client = await this.#pool.connect();
    // La ventana de empresa se toma en la sesion, antes del `begin`, y siempre: la exclusiva para una
    // reconstruccion y la compartida para cualquier otra transaccion de la empresa. Adentro llegaria
    // tarde —el pedido es un `SELECT` y en `repeatable read` el primer `SELECT` fija la foto—, asi que
    // la foto quedaria tomada antes de que el que tenia la ventana commitee: el que espero leeria el
    // mundo de antes y podria pisar lo que el otro acaba de escribir. La de sistema sigue siendo un
    // `lock table`, que no toma foto y lo pide quien la necesita adentro de la transaccion.
    const window = scope === null ? null : exclusive ? 'exclusive' : 'shared';
    let releaseFailure: Error | undefined;

    try {
      if (window === 'exclusive') {
        await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [
          windowKey(scope!),
        ]);
      }

      if (window === 'shared') {
        await client.query('select pg_advisory_lock_shared(hashtextextended($1, 0))', [
          windowKey(scope!),
        ]);
      }

      await client.query(
        isolation === 'snapshot' ? 'begin isolation level repeatable read' : 'begin',
      );

      // `set local` y no `select set_config(..., true)`: las dos duran la transaccion, pero `set_config`
      // es un `SELECT` y en `repeatable read` el primer `SELECT` fija la foto. La ventana exclusiva de
      // la reconstruccion depende de lo contrario —bloquear primero y leer despues—, asi que fijar el
      // snapshot aca dejaria la ventana mirando una foto anterior al movimiento que espero. `SET LOCAL`
      // es una sentencia de utilidad y no toma snapshot. Medido: con `set_config` la fila que la ventana
      // espero no se ve; con `set local`, si.
      if (scope !== null) {
        await client.query(`set local app.company_id = ${client.escapeLiteral(scope.value)}`);
      }

      const value = await this.#open.run(
        { client, isolation, exclusive, company: scope, window: window ?? 'none' },
        work,
      );
      await client.query('commit');
      return value;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      if (window !== null) {
        // El `commit` no suelta un bloqueo de sesion. Si tampoco se puede soltar aca, la conexion no
        // puede volver al pool sujeta a una ventana que nadie va a abrir: se descarta con el error.
        const release =
          window === 'exclusive' ? 'pg_advisory_unlock' : 'pg_advisory_unlock_shared';

        releaseFailure = await client
          .query(`select ${release}(hashtextextended($1, 0))`, [windowKey(scope!)])
          .then(() => undefined)
          .catch((error: Error) => error);
      }

      client.release(releaseFailure);
    }
  }
}

/**
 * La ventana de una empresa: la clave del bloqueo de asesoramiento que la coordina.
 *
 * Lleva un prefijo propio para no caer en el espacio de claves de los pares de existencias, que se
 * derivan de la identidad del par: `ALM-1` de una empresa es el mismo par en otra, y sus registros no
 * tienen por que esperarse. El hash de un texto es estable en cualquier conexion del mismo servidor, y
 * una colision bloquea de mas, nunca de menos.
 */
function windowKey(company: CompanyId): string {
  return `inventory-company:${company.value}`;
}

function sameCompany(left: CompanyId | null, right: CompanyId | null): boolean {
  return left === null || right === null ? left === right : left.equals(right);
}
