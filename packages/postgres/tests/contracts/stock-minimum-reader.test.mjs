import { after } from 'node:test';

import { CompanyId } from '@pazos-dev/inventory-core';
import { stockMinimumReaderContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import { PgStockMinimumReader, PgStockMinimumWriter } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('stock-minimum-reader-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const writer = new PgStockMinimumWriter(session);

after(async () => {
  await pool.end();
});

// `stock_minimum` tiene clave foranea contra `warehouse`: los pares de la suite necesitan sus
// almacenes antes de escribir el minimo.
async function seedParents() {
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  await seedWarehouse(pool, COMPANY, 'WH-2', 'Norte');
}

// El contrato crea su lector al empezar cada caso: ahi se trunca la base y se siembran los padres,
// asi que ningun caso ve lo que dejo el anterior.
async function createReader() {
  await resetDatabase(pool);
  await seedParents();
  return new PgStockMinimumReader(session);
}

// El lector no escribe: el sembrado pasa por el escritor del mismo adaptador.
async function seedMinimums(_reader, minimums) {
  for (const minimum of minimums) {
    await writer.save(minimum);
  }
}

stockMinimumReaderContract({ createReader, seedMinimums });
