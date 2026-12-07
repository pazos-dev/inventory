import { deepEqual, equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { PageQuery } from '../application/shared/index.js';
import type { MovementReader } from '../application/movement/index.js';
import { Movement } from '../domain/movement/index.js';

/**
 * `seed` trae exactamente tres movimientos: los casos piden paginas de a dos.
 *
 * `createReader` sin argumentos siembra `seed`; con una lista, guarda esa lista en vez de la de la
 * fabrica. Es la unica forma de que el caso del orden siembre sus propios movimientos sin que la
 * fabrica tenga que adivinar la historia que el caso necesita.
 */
export interface MovementReaderContractFactory {
  readonly createReader: (seed?: readonly Movement[]) => MovementReader | Promise<MovementReader>;
  readonly seed: readonly Movement[];
}

const JANUARY = new Date('2026-01-15T10:00:00.000Z');

function sampleMovement(id: string, quantity: number, occurredAt: Date = JANUARY): Movement {
  return new Movement({
    id,
    articleId: 'ART-1',
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: 'WH-1',
    destinationLocationId: 'LOC-1',
    quantity,
    occurredAt,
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

  test('movement reader returns the location of each effect of a stored movement', async () => {
    const reader = await createReader([
      new Movement({
        id: 'MOV-LOCATED',
        articleId: 'ART-1',
        reason: 'adjustment',
        originWarehouseId: 'WH-1',
        originLocationId: 'LOC-1',
        destinationWarehouseId: 'WH-2',
        destinationLocationId: 'LOC-2',
        quantity: 1,
        occurredAt: JANUARY,
      }),
    ]);

    const listed = await reader.list(page(1, 0));

    // El historial conserva la ubicacion de cada lado: es parte de la identidad que el movimiento toca.
    deepEqual(
      listed.map((movement) =>
        movement.effects.map((effect) => [
          effect.warehouseId.value,
          effect.direction,
          effect.locationId?.value ?? null,
        ]),
      ),
      [
        [
          ['WH-1', 'out', 'LOC-1'],
          ['WH-2', 'in', 'LOC-2'],
        ],
      ],
    );
  });

  test('movement reader lists in the order the movements were recorded', async () => {
    const at = (iso: string): Date => new Date(iso);

    // La fecha del negocio esta desordenada a proposito: el orden de la historia es el de registro.
    const history = [
      sampleMovement('MOV-C', 1, at('2026-02-01T00:00:00.000Z')),
      sampleMovement('MOV-A', 1, at('2026-03-01T00:00:00.000Z')),
      sampleMovement('MOV-E', 1, at('2026-01-01T00:00:00.000Z')),
      sampleMovement('MOV-D', 1, at('2026-02-01T00:00:00.000Z')),
      sampleMovement('MOV-B', 1, at('2026-01-01T00:00:00.000Z')),
    ];
    const reader = await createReader(history);

    const listed = await reader.list(page(history.length, 0));
    const sequence = listed.map((movement) => movement.id.value).join('|');

    equal(sequence, 'MOV-C|MOV-A|MOV-E|MOV-D|MOV-B');

    // Dos paginas consecutivas componen la misma secuencia que una sola: el orden es estable.
    const firstPage = await reader.list(page(2, 0));
    const secondPage = await reader.list(page(2, 2));
    const thirdPage = await reader.list(page(2, 4));

    equal([...firstPage, ...secondPage, ...thirdPage].map((m) => m.id.value).join('|'), sequence);
  });
}
