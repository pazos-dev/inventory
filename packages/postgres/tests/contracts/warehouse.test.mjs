import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { CompanyId, Warehouse } from '@pazos-dev/inventory-core';
import {
  warehouseReaderContract,
  warehouseWriterContract,
} from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import { PgWarehouseReader, PgWarehouseWriter } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';

const pool = createPool();
const COMPANY = new CompanyId('warehouse-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const reader = new PgWarehouseReader(session);
const writer = new PgWarehouseWriter(session);

// Los contratos no saben de motores, asi que la base limpia la pone la prueba: cada caso arranca
// vacio y los que leen escriben primero su propio seed.
const seed = ['WH-1', 'WH-2', 'WH-3'].map((id) => new Warehouse({ id, name: `Almacen ${id}` }));

after(async () => {
  await pool.end();
});

warehouseReaderContract({
  createReader: async () => {
    await resetDatabase(pool);
    for (const warehouse of seed) await writer.insert(warehouse);
    return reader;
  },
  seed,
});

warehouseWriterContract({
  createWriter: async () => {
    await resetDatabase(pool);
    return writer;
  },
});

test('warehouse reader returns the same page for the same query', async () => {
  await resetDatabase(pool);
  for (const id of ['WH-3', 'WH-1', 'WH-2']) {
    await writer.insert(new Warehouse({ id, name: id }));
  }

  const first = await reader.list({ limit: 2, offset: 0 });
  const second = await reader.list({ limit: 2, offset: 0 });

  // Sin un orden explicito la pagina depende del plan y la segunda consulta puede devolver otra.
  assert.deepEqual(
    first.map((warehouse) => warehouse.id.value),
    ['WH-1', 'WH-2'],
  );
  assert.deepEqual(
    second.map((warehouse) => warehouse.id.value),
    ['WH-1', 'WH-2'],
  );
});
