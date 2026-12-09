import { deepEqual, equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { UnitOfWork, UnitOfWorkRequest } from '../application/movement/index.js';

export interface UnitOfWorkContractFactory {
  readonly createUnitOfWork: () => UnitOfWork | Promise<UnitOfWork>;
  /**
   * Las peticiones que el adaptador recibio en `run`, en orden.
   *
   * Es obligatorio: la reconstruccion pide `{ isolation: 'snapshot' }` y un adaptador que descarte
   * esa peticion tiene que fallar el contrato, no esquivarlo dejando el gancho ausente.
   */
  readonly requests: () => readonly UnitOfWorkRequest[];
}

export function unitOfWorkContract({
  createUnitOfWork,
  requests,
}: UnitOfWorkContractFactory): void {
  test('unit of work returns the value the work resolves to', async () => {
    const unitOfWork = await createUnitOfWork();

    const value = await unitOfWork.run(async () => 42);

    equal(value, 42);
  });

  test('unit of work lets a failure inside the work reach the caller', async () => {
    const unitOfWork = await createUnitOfWork();
    const failure = new Error('the work failed');

    const threw = await runCatching(() =>
      unitOfWork.run(async () => {
        throw failure;
      }),
    );

    equal(threw, failure);
  });

  test('unit of work resolves only after the work finished', async () => {
    const unitOfWork = await createUnitOfWork();
    let finished = false;

    await unitOfWork.run(async () => {
      await Promise.resolve();
      finished = true;
      return 'done';
    });

    ok(finished);
  });

  test('unit of work reaches the adapter with the request the caller passes', async () => {
    const unitOfWork = await createUnitOfWork();
    const request: UnitOfWorkRequest = { isolation: 'snapshot' };

    await unitOfWork.run(async () => undefined, request);

    const received = requests();
    deepEqual(received[received.length - 1], request);
  });

  test('unit of work reaches the adapter with an exclusive window request', async () => {
    const unitOfWork = await createUnitOfWork();

    // La reconstruccion necesita las dos cosas juntas: el instante fijo de `snapshot` y la garantia
    // de que nadie escribe mientras reemplaza. Un adaptador que reciba solo la primera tiene que
    // fallar el contrato, no cumplir la mitad del pedido.
    const request: UnitOfWorkRequest = { isolation: 'snapshot', exclusive: true };

    await unitOfWork.run(async () => undefined, request);

    const received = requests();
    deepEqual(received[received.length - 1], request);
  });
}

/** El limite de la transaccion no se ve por el puerto: lo unico observable es el valor o el fallo. */
async function runCatching(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }

  return null;
}
