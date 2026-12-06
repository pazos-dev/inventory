import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { PageQuery } from '../application/shared/index.js';
import type { MovementReader } from '../application/movement/index.js';
import { Movement } from '../domain/movement/index.js';

/** `seed` trae exactamente tres movimientos y en un orden estable: los casos piden paginas de a dos. */
export interface MovementReaderContractFactory {
  readonly createReader: () => MovementReader | Promise<MovementReader>;
  readonly seed: readonly Movement[];
}

function sampleMovement(id: string, quantity: number): Movement {
  return new Movement({
    id,
    articleId: 'ART-1',
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: 'WH-1',
    quantity,
    occurredAt: new Date('2026-01-15T10:00:00.000Z'),
  });
}

function ids(movements: readonly Movement[]): readonly string[] {
  return movements.map((movement) => movement.id.value).sort();
}

function page(limit: number, offset: number): PageQuery {
  return { limit, offset };
}

export function movementReaderContract({ createReader, seed }: MovementReaderContractFactory): void {
  ok(seed.length === 3, 'the seed needs exactly three movements');
  const second = seed[1];
  ok(second !== undefined);

  test('movement reader finds a stored movement by id', async () => {
    const reader = await createReader();

    const found = await reader.findById(second.id);

    ok(found !== null);
    equal(found.id.value, second.id.value);
  });

  test('movement reader answers null for an unknown id', async () => {
    const reader = await createReader();

    const found = await reader.findById(sampleMovement('MOV-UNKNOWN', 1).id);

    equal(found, null);
  });

  test('movement reader lists at most the requested limit and skips the offset', async () => {
    const reader = await createReader();

    const all = await reader.list(page(seed.length, 0));
    const head = await reader.list(page(2, 0));
    const tail = await reader.list(page(2, 2));

    equal(head.length, 2);
    equal(tail.length, 1);
    equal(ids([...head, ...tail]).join('|'), ids(all).join('|'));
    equal(new Set(ids([...head, ...tail])).size, seed.length);
  });

  test('movement reader never returns more movements than the limit', async () => {
    const reader = await createReader();

    const onlyOne = await reader.list(page(1, 0));

    equal(onlyOne.length, 1);
  });
}
