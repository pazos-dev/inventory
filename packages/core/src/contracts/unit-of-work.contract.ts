import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { UnitOfWork } from '../application/movement/index.js';

export interface UnitOfWorkContractFactory {
  readonly createUnitOfWork: () => UnitOfWork | Promise<UnitOfWork>;
}

export function unitOfWorkContract({ createUnitOfWork }: UnitOfWorkContractFactory): void {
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
