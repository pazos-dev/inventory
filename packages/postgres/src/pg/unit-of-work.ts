import type { UnitOfWork, UnitOfWorkRequest } from '@pazos-dev/inventory-core';

import type { PgSession } from './session.js';

/** La transaccion del adaptador: una conexion, un `begin`, y el trabajo adentro. */
export class PgUnitOfWork implements UnitOfWork {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  run<T>(work: () => Promise<T>, request?: UnitOfWorkRequest): Promise<T> {
    return this.#session.transaction(request?.isolation, work);
  }
}
