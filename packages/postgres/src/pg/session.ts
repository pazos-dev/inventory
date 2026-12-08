import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

import { SnapshotUnavailableError } from './snapshot-unavailable-error.js';

type OpenTransaction = {
  readonly client: PoolClient;
  readonly isolation: 'snapshot' | undefined;
};

/**
 * Canal de acceso a Postgres del adaptador.
 *
 * Los puertos del motor no reciben un handle de transaccion, asi que el cliente activo viaja por
 * `AsyncLocalStorage`: un repositorio consulta la sesion y queda adentro de la transaccion que
 * abrio `PgUnitOfWork`, sin tocar el contrato de los puertos. Cada transaccion tiene su propio
 * cliente; `PgUnitOfWork` las abre de a una, asi que la foto de una no se cruza con la de otra.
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

  /** Si el trabajo que corre ahora esta adentro de una transaccion de esta sesion. */
  isOpen(): boolean {
    return this.#open.getStore() !== undefined;
  }

  /**
   * `snapshot` es `repeatable read`: la foto fija que la reconstruccion de existencias necesita.
   * El `finally` devuelve el cliente al pool aunque el `commit` falle, o el pool se queda sin
   * conexiones despues de unos cuantos errores.
   *
   * Una transaccion anidada se une a la de afuera: no hay handle que pasar por el puerto, asi que dos
   * transacciones en la misma pila serian dos bases distintas para el mismo trabajo. Si la de afuera
   * ya es `snapshot`, la de adentro lo hereda; si no lo es y la de adentro lo pide, no hay forma de
   * darselo y el pedido falla en vez de resolverse en silencio.
   */
  async transaction<T>(isolation: 'snapshot' | undefined, work: () => Promise<T>): Promise<T> {
    const open = this.#open.getStore();

    if (open !== undefined) {
      if (isolation === 'snapshot' && open.isolation !== 'snapshot') {
        throw new SnapshotUnavailableError();
      }

      return work();
    }

    const client = await this.#pool.connect();

    try {
      await client.query(
        isolation === 'snapshot' ? 'begin isolation level repeatable read' : 'begin',
      );
      const value = await this.#open.run({ client, isolation }, work);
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
