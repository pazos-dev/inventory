import { deepEqual, equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { PageQuery } from '../application/shared/index.js';
import type { MovementReader } from '../application/movement/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { Movement, type MovementId } from '../domain/movement/index.js';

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

/**
 * Movimiento con referencia y motivo elegidos: los casos de lectura por referencia necesitan varios
 * motivos y una referencia que otro movimiento no lleva.
 */
function referencedMovement(
  id: string,
  options: {
    readonly reason?: string;
    readonly reference?: string | null;
    readonly articleId?: string;
    readonly direction?: 'in' | 'out';
  } = {},
): Movement {
  const direction = options.direction ?? 'in';

  return new Movement({
    id,
    articleId: options.articleId ?? 'ART-1',
    reason: options.reason ?? 'purchase',
    reference: options.reference ?? null,
    originWarehouseId: direction === 'out' ? 'WH-1' : null,
    originLocationId: direction === 'out' ? 'LOC-1' : null,
    destinationWarehouseId: direction === 'in' ? 'WH-1' : null,
    destinationLocationId: direction === 'in' ? 'LOC-1' : null,
    quantity: 1,
    occurredAt: JANUARY,
  });
}

function ids(movements: readonly Movement[]): readonly string[] {
  return movements.map((movement) => movement.id.value).sort();
}

/** La secuencia tal como llega, sin ordenar: los casos del cursor comparan posiciones, no conjuntos. */
function sequenceOf(movements: readonly Movement[]): string {
  return movements.map((movement) => movement.id.value).join('|');
}

function page(limit: number, offset: number): PageQuery {
  return { limit, offset };
}

/**
 * Recorre la historia con `listAfter` en paginas de `limit`, copiando el ultimo id que recibe como
 * cursor de la proxima, y corta con la primera pagina incompleta.
 */
async function walkAfter(
  reader: MovementReader,
  after: MovementId | null,
  limit: number,
): Promise<readonly Movement[]> {
  const collected: Movement[] = [];
  let cursor = after;

  for (;;) {
    const current = await reader.listAfter(cursor, limit);
    collected.push(...current);

    const last = current[current.length - 1];

    if (current.length < limit || last === undefined) {
      return collected;
    }

    cursor = last.id;
  }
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

  test('movement reader starting from a null cursor returns the same pages as the list', async () => {
    const history = ['MOV-1', 'MOV-2', 'MOV-3', 'MOV-4', 'MOV-5'].map((id, index) =>
      sampleMovement(id, index + 1),
    );
    const reader = await createReader(history);

    const listed = await reader.list(page(history.length, 0));
    const first = await reader.listAfter(null, 2);
    const streamed = await walkAfter(reader, null, 2);

    // Misma primera pagina y misma secuencia completa: el cursor no cambia lo que la historia dice.
    equal(sequenceOf(first), sequenceOf(listed.slice(0, 2)));
    equal(sequenceOf(streamed), sequenceOf(listed));
    equal(new Set(streamed.map((movement) => movement.id.value)).size, history.length);
  });

  test('movement reader pages exactly the movements after the cursor, without repeats or gaps', async () => {
    const history = ['MOV-1', 'MOV-2', 'MOV-3', 'MOV-4', 'MOV-5'].map((id, index) =>
      sampleMovement(id, index + 1),
    );
    const reader = await createReader(history);
    const listed = await reader.list(page(history.length, 0));
    const second = listed[1];
    ok(second !== undefined);

    // Paginas de uno: el caso mas chico que puede repetir o saltear una posicion.
    const rest = await walkAfter(reader, second.id, 1);

    equal(sequenceOf(rest), sequenceOf(listed.slice(2)));
    equal(new Set(rest.map((movement) => movement.id.value)).size, rest.length);
    equal(rest.length, listed.length - 2);
  });

  test('movement reader answers an empty page after the last movement', async () => {
    const reader = await createReader();
    const listed = await reader.list(page(seed.length, 0));
    const last = listed[listed.length - 1];
    ok(last !== undefined);

    const after = await reader.listAfter(last.id, 2);

    equal(after.length, 0);
  });

  test('movement reader returns every reason of a reference and nothing of another', async () => {
    const reader = await createReader([
      referencedMovement('MOV-PURCHASE', { reference: 'SALE-9' }),
      referencedMovement('MOV-RETURN', { reason: 'return', reference: 'SALE-9' }),
      referencedMovement('MOV-SALE', { reason: 'sale', reference: 'SALE-9', direction: 'out' }),
      referencedMovement('MOV-OTHER', { reference: 'OTHER-1' }),
      referencedMovement('MOV-UNREFERENCED'),
    ]);

    const found = await reader.findByReference('SALE-9');
    const unknown = await reader.findByReference('NOPE-1');

    equal(ids(found).join('|'), ['MOV-PURCHASE', 'MOV-RETURN', 'MOV-SALE'].join('|'));
    equal(unknown.length, 0);
  });

  test('movement reader pages the movements of an article and keeps another article out', async () => {
    const reader = await createReader([
      referencedMovement('MOV-A'),
      referencedMovement('MOV-B'),
      referencedMovement('MOV-C'),
      referencedMovement('MOV-OTHER', { articleId: 'ART-2' }),
    ]);
    const article = new ArticleId('ART-1');

    const head = await reader.findByArticle(article, page(2, 0));
    const tail = await reader.findByArticle(article, page(2, 2));
    const onlyOther = await reader.findByArticle(new ArticleId('ART-2'), page(10, 0));

    equal(head.length, 2);
    equal(tail.length, 1);
    equal(new Set(ids([...head, ...tail])).size, 3);
    ok([...head, ...tail].every((movement) => movement.articleId.value === article.value));
    equal(onlyOther.length, 1);
    equal(onlyOther[0]?.id.value, 'MOV-OTHER');
  });
}
