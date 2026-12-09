import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

import { ExclusiveWindowUnavailableError } from './exclusive-window-unavailable-error.js';
import { SnapshotUnavailableError } from './snapshot-unavailable-error.js';

type OpenTransaction = {
  readonly client: PoolClient;
  readonly isolation: 'snapshot' | undefined;
  readonly exclusive: boolean;
};

/**
 * Canal de acceso a Postgres del adaptador.
 *
 * Los puertos del motor no reciben un handle de transaccion, asi que el cliente activo viaja por
 * `AsyncLocalStorage`: un repositorio consulta la sesion y queda adentro de la transaccion que
 * abrio `PgUnitOfWork`, sin tocar el contrato de los puertos. Cada transaccion tiene su propio
 * cliente, asi que dos corridas concurrentes no se ven entre si.
 */
export class PgSession {
  readonly #pool: Pool;
  readonly #open = new AsyncLocalStorage<OpenTransaction>();

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    const open = this.#open.getStore();

    if (open === undefined) {
      return values === undefined ? this.#pool.query<R>(text) : this.#pool.query<R>(text, values);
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
   * darselo y el pedido falla en vez de resolverse en silencio. Lo mismo vale para `exclusive`: el
   * bloqueo se toma antes de la primera lectura y una transaccion que ya leyo no lo puede recuperar.
   */
  async transaction<T>(
    isolation: 'snapshot' | undefined,
    work: () => Promise<T>,
    exclusive = false,
  ): Promise<T> {
    const open = this.#open.getStore();

    if (open !== undefined) {
      if (isolation === 'snapshot' && open.isolation !== 'snapshot') {
        throw new SnapshotUnavailableError();
      }

      if (exclusive && !open.exclusive) {
        throw new ExclusiveWindowUnavailableError();
      }

      return work();
    }

    const client = await this.#pool.connect();

    try {
      await client.query(
        isolation === 'snapshot' ? 'begin isolation level repeatable read' : 'begin',
      );
      const value = await this.#open.run({ client, isolation, exclusive }, work);
      await client.query('commit');
      return value;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
