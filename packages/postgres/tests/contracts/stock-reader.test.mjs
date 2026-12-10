import { after } from 'node:test';

import { CompanyId } from '@pazos-dev/inventory-core';
import { stockReaderContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import { PgStockRepository } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedLocation, seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('stock-reader-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);

after(async () => {
  await pool.end();
});

// Almacenes y ubicaciones que las claves foraneas exigen. La suite escribe existencias; las filas
// padre que no le tocan a ella las crea el fixture.
async function seedParents() {
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  await seedWarehouse(pool, COMPANY, 'WH-2', 'Norte');
  await seedLocation(pool, COMPANY, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['A', '1'],
    code: 'LOC-1',
  });
  await seedLocation(pool, COMPANY, {
    id: 'LOC-2',
    warehouseId: 'WH-1',
    segments: ['A', '2'],
    code: 'LOC-2',
  });
}

// El contrato crea su lector al empezar cada caso: ahi se trunca la base y se siembran los padres,
// asi que ningun caso ve lo que dejo el anterior.
async function createReader() {
  await resetDatabase(pool);
  await seedParents();
  return new PgStockRepository(session);
}

stockReaderContract({ createReader });
