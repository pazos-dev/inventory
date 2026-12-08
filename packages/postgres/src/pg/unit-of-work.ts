import type { UnitOfWork, UnitOfWorkRequest } from '@pazos-dev/inventory-core';

import type { PgSession } from './session.js';

/**
 * La transaccion del adaptador: una conexion, un `begin`, y el trabajo adentro.
 *
 * Los trabajos se serializan: una transaccion abierta por vez, como la transaccion del adaptador que
 * el propio nucleo documenta en sus pruebas. Paralelizarlos deja que dos registros lean la misma
 * existencia y uno pise al otro, y que una reconstruccion se cruce con un movimiento que todavia no
 * esta en el historial que leyo. El costo es throughput; la alternativa es una existencia que no se
 * puede explicar.
 *
 * Una llamada anidada no se encola: se une a la transaccion que ya esta abierta, o quedaria esperando
 * detras de si misma.
 */
export class PgUnitOfWork implements UnitOfWork {
  readonly #session: PgSession;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(session: PgSession) {
    this.#session = session;
  }

  run<T>(work: () => Promise<T>, request?: UnitOfWorkRequest): Promise<T> {
    if (this.#session.isOpen()) {
      return this.#session.transaction(request?.isolation, work);
    }

    const running = this.#tail.then(
      () => this.#session.transaction(request?.isolation, work),
      () => this.#session.transaction(request?.isolation, work),
    );

    this.#tail = running.then(
      () => undefined,
      () => undefined,
    );

    return running;
  }
}
