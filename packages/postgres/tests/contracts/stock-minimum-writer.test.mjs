import { after } from 'node:test';

import { stockMinimumWriterContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import { PgStockMinimumReader, PgStockMinimumWriter } from '../../dist/index.js';
import { createPool, resetDatabase } from '../support/database.mjs';
import { seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const session = new PgSession(pool);

after(async () => {
  await pool.end();
});

// El contrato arma un arnes nuevo por caso: ahi se trunca la base y se siembra el almacen que la
// clave foranea de `stock_minimum` exige.
async function createHarness() {
  await resetDatabase(pool);
  await seedWarehouse(pool, 'WH-1', 'Central');

  return {
    writer: new PgStockMinimumWriter(session),
    reader: new PgStockMinimumReader(session),
  };
}

stockMinimumWriterContract({ createHarness });
