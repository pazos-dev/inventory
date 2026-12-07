import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { LocationReader, LocationWriter } from '../application/location/index.js';
import type { PageQuery } from '../application/shared/index.js';
import { Location } from '../domain/location/index.js';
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

export function locationReaderContract({
  createReader,
  seedLocations,
}: LocationReaderContractFactory): void {
  const sample = sampleLocations();
  const stored = sample[1];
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

    equal(head.length, 2);
    equal(tail.length, 1);
    equal(ids([...head, ...tail]).join('|'), ids(all).join('|'));
    equal(new Set(ids([...head, ...tail])).size, 3);
  });

  test('location reader never returns a location of another warehouse', async () => {
    const reader = await createReader();
    await seed(reader, sample);

    const onlyFirst = await reader.listByWarehouse(first, page(10, 0));
    const onlySecond = await reader.listByWarehouse(second, page(10, 0));

    equal(onlyFirst.length, 3);
    ok(onlyFirst.every((saved) => saved.warehouseId.value === first.value));
    equal(onlySecond.length, 1);
    equal(onlySecond[0]?.id.value, 'LOC-4');
  });
}
