import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { LocationDirectory } from '../application/location/index.js';
import { Location } from '../domain/location/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

/**
 * El directorio solo responde, no da de alta, asi que el sembrado entra por el adaptador: la suite
 * le entrega las ubicaciones y el las deja en su propio store.
 */
export interface LocationDirectoryContractFactory {
  readonly createDirectory: () => LocationDirectory | Promise<LocationDirectory>;
  readonly seedLocations: (
    directory: LocationDirectory,
    locations: readonly Location[],
  ) => Promise<void>;
}

const first = new WarehouseId('WH-1');
const second = new WarehouseId('WH-2');

function location(id: string, warehouseId: WarehouseId, segments: readonly string[]): Location {
  return new Location({ id, warehouseId: warehouseId.value, segments });
}

/** Dos ubicaciones del primer almacen y una del segundo: el par que no coincide tiene que dar false. */
function sampleLocations(): readonly Location[] {
  return [
    location('LOC-1', first, ['E', 'A', '1']),
    location('LOC-2', first, ['E', 'A', '2']),
    location('LOC-3', second, ['E', 'B', '1']),
  ];
}

export function locationDirectoryContract({
  createDirectory,
  seedLocations,
}: LocationDirectoryContractFactory): void {
  const sample = sampleLocations();
  const [located, sameWarehouse, otherWarehouse] = sample;
  ok(located !== undefined && sameWarehouse !== undefined && otherWarehouse !== undefined);

  test('location directory answers true for a location of that warehouse', async () => {
    const directory = await createDirectory();
    await seedLocations(directory, sample);

    equal(await directory.existsIn(first, located.id), true);
    equal(await directory.existsIn(first, sameWarehouse.id), true);
  });

  test('location directory answers false for a location of another warehouse', async () => {
    const directory = await createDirectory();
    await seedLocations(directory, sample);

    // La ubicacion existe, pero en el otro almacen: para este par es una ubicacion que no esta.
    equal(await directory.existsIn(second, located.id), false);
    equal(await directory.existsIn(first, otherWarehouse.id), false);
  });

  test('location directory answers false for an unknown location', async () => {
    const directory = await createDirectory();
    await seedLocations(directory, sample);

    equal(await directory.existsIn(first, location('LOC-9', first, ['E', 'A', '9']).id), false);
  });
}
