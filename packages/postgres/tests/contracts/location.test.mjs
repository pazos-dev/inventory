import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { CompanyId, Location, LocationId, WarehouseId } from '@pazos-dev/inventory-core';
import {
  locationDirectoryContract,
  locationReaderContract,
  locationWriterContract,
} from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import { PgLocationDirectory, PgLocationReader, PgLocationWriter } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('location-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const reader = new PgLocationReader(session);
const writer = new PgLocationWriter(session);
const directory = new PgLocationDirectory(session);

after(async () => {
  await pool.end();
});

// La ubicacion tiene clave foranea al almacen y las suites de ubicaciones no escriben almacenes: se
// siembran, y la base se limpia antes en cada caso.
async function emptyDatabase(...warehouseIds) {
  await resetDatabase(pool);
  for (const id of warehouseIds) await seedWarehouse(pool, COMPANY, id);
}

async function seedLocations(_directory, locations) {
  for (const location of locations) await writer.insert(location);
}

locationReaderContract({
  createReader: async () => {
    await emptyDatabase('WH-1', 'WH-2', 'WH-3');
    return reader;
  },
  seedLocations,
});

locationWriterContract({
  createWriter: async () => {
    await emptyDatabase('WH-1');
    return writer;
  },
});

locationDirectoryContract({
  createDirectory: async () => {
    await emptyDatabase('WH-1', 'WH-2');
    return directory;
  },
  seedLocations,
});

test('location reader returns the same page for the same query', async () => {
  await emptyDatabase('WH-1');
  const warehouseId = new WarehouseId('WH-1');
  const locations = [
    new Location({ id: 'LOC-1', warehouseId: 'WH-1', segments: ['E', 'A', '1'] }),
    new Location({ id: 'LOC-2', warehouseId: 'WH-1', segments: ['E', 'A', '2'] }),
    new Location({ id: 'LOC-3', warehouseId: 'WH-1', segments: ['E', 'B', '1'] }),
  ];
  for (const location of locations) await writer.insert(location);

  const query = { limit: 2, offset: 1 };
  const first = await reader.listByWarehouse(warehouseId, query);
  const second = await reader.listByWarehouse(warehouseId, query);

  // Sin un orden explicito la pagina depende del plan y la segunda consulta puede devolver otra.
  assert.deepEqual(
    first.map((location) => location.id.value),
    ['LOC-2', 'LOC-3'],
  );
  assert.deepEqual(
    second.map((location) => location.id.value),
    ['LOC-2', 'LOC-3'],
  );
});

test('location reader returns the same page for the same cursor', async () => {
  await emptyDatabase('WH-1');
  const warehouseId = new WarehouseId('WH-1');
  const locations = [
    new Location({ id: 'LOC-1', warehouseId: 'WH-1', segments: ['E', 'A', '1'] }),
    new Location({ id: 'LOC-2', warehouseId: 'WH-1', segments: ['E', 'A', '2'] }),
    new Location({ id: 'LOC-3', warehouseId: 'WH-1', segments: ['E', 'B', '1'] }),
  ];
  for (const location of locations) await writer.insert(location);

  const cursor = new LocationId('LOC-1');
  const first = await reader.listByWarehouseAfter(warehouseId, cursor, 2);
  const second = await reader.listByWarehouseAfter(warehouseId, cursor, 2);

  // El cursor corta el rango: la misma pagina no depende del plan ni de lo ya recorrido.
  assert.deepEqual(
    first.map((location) => location.id.value),
    ['LOC-2', 'LOC-3'],
  );
  assert.deepEqual(
    second.map((location) => location.id.value),
    ['LOC-2', 'LOC-3'],
  );
});

test('location reader refuses a cursor that does not exist instead of ending the listing', async () => {
  await emptyDatabase('WH-1');
  const warehouseId = new WarehouseId('WH-1');
  await writer.insert(
    new Location({ id: 'LOC-1', warehouseId: 'WH-1', segments: ['E', 'A', '1'] }),
  );

  // Una pagina vacia se lee como el final: con un cursor que no existe, el que recorre el listado se
  // quedaria con media lista y sin senal de que le falta el resto.
  await assert.rejects(
    () => reader.listByWarehouseAfter(warehouseId, new LocationId('LOC-UNKNOWN'), 10),
    (error) =>
      error.name === 'UnknownLocationCursorError' &&
      error.cursor === 'LOC-UNKNOWN' &&
      error.message ===
        'there is no location with id LOC-UNKNOWN: the listing cannot continue from it',
  );
});
