import { equal, ok, rejects } from 'node:assert/strict';
import test from 'node:test';

import type { LocationReader, LocationWriter } from '../application/location/index.js';
import type { PageQuery } from '../application/shared/index.js';
import { Location, type LocationId } from '../domain/location/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

export interface LocationReaderContractFactory {
  readonly createReader: () => LocationReader | Promise<LocationReader>;
  /**
   * Como deja el adaptador una ubicacion ya escrita. Por defecto es el `insert` del lector cuando
   * tambien escribe; el adaptador de solo lectura pasa aca su propio camino.
   */
  readonly seedLocations?: (
    reader: LocationReader,
    locations: readonly Location[],
  ) => Promise<void>;
}

const first = new WarehouseId('WH-1');
const second = new WarehouseId('WH-2');
const empty = new WarehouseId('WH-3');

function location(id: string, warehouseId: WarehouseId, segments: readonly string[]): Location {
  return new Location({ id, warehouseId: warehouseId.value, segments });
}

/** Tres ubicaciones del primer almacen y una del segundo: los casos piden paginas de a dos. */
function sampleLocations(): readonly Location[] {
  return [
    location('LOC-1', first, ['E', 'A', '1']),
    location('LOC-2', first, ['E', 'A', '2']),
    location('LOC-3', first, ['E', 'B', '1']),
    location('LOC-4', second, ['E', 'A', '1']),
  ];
}

function page(limit: number, offset: number): PageQuery {
  return { limit, offset };
}

function ids(locations: readonly Location[]): readonly string[] {
  return locations.map((saved) => saved.id.value).sort();
}

/** La secuencia tal como llega, sin ordenar: el contrato promete el orden de id. */
function sequenceOf(locations: readonly Location[]): string {
  return locations.map((saved) => saved.id.value).join('|');
}

/**
 * Recorre la lista con el cursor en paginas de `limit`, copiando el ultimo id que recibe como cursor
 * de la proxima, y corta con la primera pagina incompleta. El techo de paginas es del caso: un lector
 * que nunca avanza tiene que fallar la asercion, no colgar la suite.
 */
async function walkAfter(
  reader: LocationReader,
  warehouseId: WarehouseId,
  after: LocationId | null,
  limit: number,
  maxPages: number,
): Promise<readonly Location[]> {
  const collected: Location[] = [];
  let cursor = after;

  for (let pages = 0; pages < maxPages; pages += 1) {
    const current = await reader.listByWarehouseAfter(warehouseId, cursor, limit);
    collected.push(...current);

    const last = current[current.length - 1];

    if (current.length < limit || last === undefined) {
      return collected;
    }

    cursor = last.id;
  }

  return collected;
}

/**
 * Recorre la lista por `offset`, saltando de pagina a pagina lo que ya leyo, y corta con la primera
 * pagina incompleta: el que pagina por `offset` no tiene cursor que copiar, solo el salto.
 */
async function walkOffset(
  reader: LocationReader,
  warehouseId: WarehouseId,
  limit: number,
  maxPages: number,
): Promise<readonly Location[]> {
  const collected: Location[] = [];

  for (let pages = 0; pages < maxPages; pages += 1) {
    const current = await reader.listByWarehouse(warehouseId, page(limit, pages * limit));
    collected.push(...current);

    if (current.length < limit) {
      return collected;
    }
  }

  return collected;
}

export function locationReaderContract({
  createReader,
  seedLocations,
}: LocationReaderContractFactory): void {
  const sample = sampleLocations();
  const head = sample[0];
  const stored = sample[1];
  ok(head !== undefined);
  ok(stored !== undefined);

  const seed = async (reader: LocationReader, locations: readonly Location[]): Promise<void> => {
    if (seedLocations !== undefined) {
      await seedLocations(reader, locations);
      return;
    }

    // Un lector de solo lectura no siembra solo: sin el gancho no habria caso que correr.
    const insert = (reader as Partial<LocationWriter>).insert;
    if (insert === undefined) {
      throw new Error('the location reader writes nothing: pass seedLocations to seed it');
    }

    for (const location of locations) {
      await insert.call(reader, location);
    }
  };

  test('location reader finds a stored location by id', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const found = await reader.findById(stored.id);

    ok(found !== null);
    equal(found.id.value, stored.id.value);
    equal(found.warehouseId.value, stored.warehouseId.value);
    equal(found.code, stored.code);
  });

  test('location reader answers null for an unknown id', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const found = await reader.findById(location('LOC-UNKNOWN', first, ['E', 'A', '9']).id);

    equal(found, null);
  });

  test('location reader answers whether a warehouse has any location', async () => {
    const reader = await createReader();
    await seed(reader, [location('LOC-1', first, ['E', 'A', '3'])]);

    equal(await reader.existsInWarehouse(first), true);
    equal(await reader.existsInWarehouse(empty), false);
  });

  test('location reader lists at most the requested limit and skips the offset', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const all = await reader.listByWarehouse(first, page(sample.length, 0));
    const head = await reader.listByWarehouse(first, page(2, 0));
    const tail = await reader.listByWarehouse(first, page(2, 2));

    // El orden de id tambien es el de esta lectura: las dos paginas recorren la misma lista.
    equal(sequenceOf(all), 'LOC-1|LOC-2|LOC-3');
    equal(sequenceOf(head), 'LOC-1|LOC-2');
    equal(sequenceOf(tail), 'LOC-3');
    equal(ids([...head, ...tail]).join('|'), ids(all).join('|'));
    equal(new Set(ids([...head, ...tail])).size, 3);
  });

  test('location reader lists at most the requested limit in id order', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const all = await reader.listByWarehouseAfter(first, null, sample.length);
    const onlyTwo = await reader.listByWarehouseAfter(first, null, 2);

    // El orden es parte del contrato: el cursor de la pagina siguiente es la ultima fila devuelta.
    equal(sequenceOf(all), 'LOC-1|LOC-2|LOC-3');
    equal(sequenceOf(onlyTwo), 'LOC-1|LOC-2');
  });

  test('location reader starting from a null cursor returns the same pages as a single page', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const all = await reader.listByWarehouseAfter(first, null, sample.length);
    const streamed = await walkAfter(reader, first, null, 2, sample.length);

    // Paginas consecutivas desde `null` componen la misma secuencia que una sola: el cursor no cambia
    // lo que la lista dice.
    equal(sequenceOf(streamed), sequenceOf(all));
    equal(new Set(ids(streamed)).size, all.length);
  });

  test('location reader pages exactly the locations after the cursor, without repeats or gaps', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const all = await reader.listByWarehouseAfter(first, null, sample.length);

    // Paginas de uno: el caso mas chico que puede repetir o saltear una posicion.
    const rest = await walkAfter(reader, first, head.id, 1, sample.length);

    equal(sequenceOf(rest), sequenceOf(all.slice(1)));
    equal(new Set(ids(rest)).size, rest.length);
    equal(rest.length, all.length - 1);
  });

  test('location reader walks the cursor and the offset pages into the same sequence', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const whole = await reader.listByWarehouseAfter(first, null, sample.length);
    const streamed = await walkAfter(reader, first, null, 2, sample.length);
    const byOffset = await walkOffset(reader, first, 2, sample.length);

    // Las dos formas de paginar tienen que dar la misma secuencia: si divergieran, quien recorre
    // leeria una lista distinta segun el camino que eligio, y el contrato no diria cual es la lista.
    equal(sequenceOf(streamed), sequenceOf(whole));
    equal(sequenceOf(byOffset), sequenceOf(whole));
  });

  test('location reader answers an empty page after the last location', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const all = await reader.listByWarehouseAfter(first, null, sample.length);
    const last = all[all.length - 1];
    ok(last !== undefined);

    const after = await reader.listByWarehouseAfter(first, last.id, 2);

    equal(after.length, 0);
  });

  test('location reader refuses a cursor that does not exist instead of ending the listing', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    // Una pagina vacia se lee como el final: con un cursor que no existe, el que recorre el listado se
    // quedaria con media lista y sin senal de que le falta el resto.
    await rejects(() =>
      reader.listByWarehouseAfter(first, location('LOC-UNKNOWN', first, ['E', 'A', '9']).id, 10),
    );
  });

  test('location reader refuses a cursor that sorts before the remaining locations', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    // `LOC-0` no existe y ordena antes de todas: `id > (...)` devolveria la lista entera y el cursor
    // invalido pasaria como posicion si la comprobacion esperara una pagina vacia.
    await rejects(() =>
      reader.listByWarehouseAfter(first, location('LOC-0', first, ['A', '0']).id, 10),
    );
  });

  test('location reader tells an empty listing from a cursor that does not exist', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    // El almacen sin ubicaciones y cursor nulo es una lista vacia de verdad: no hay nada que comprobar.
    equal((await reader.listByWarehouseAfter(empty, null, 10)).length, 0);
    // Un cursor de otro almacen no esta en esta lista, y responder vacio cortaria el recorrido.
    await rejects(() => reader.listByWarehouseAfter(empty, stored.id, 10));
  });

  test('location reader never returns a location of another warehouse', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const onlyFirst = await reader.listByWarehouseAfter(first, null, 10);
    const onlySecond = await reader.listByWarehouseAfter(second, null, 10);

    equal(onlyFirst.length, 3);
    ok(onlyFirst.every((saved) => saved.warehouseId.value === first.value));
    equal(onlySecond.length, 1);
    equal(onlySecond[0]?.id.value, 'LOC-4');
  });
}
