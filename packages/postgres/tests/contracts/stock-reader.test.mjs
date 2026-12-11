import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, CompanyId, LotId, Stock, WarehouseId } from '@pazos-dev/inventory-core';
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

test('stock reader refuses a cursor that does not exist instead of ending the reading', async () => {
  const reader = await createReader();
  const article = new ArticleId('ART-1');
  const warehouse = new WarehouseId('WH-1');

  await reader.saveMany([
    new Stock({
      articleId: article.value,
      warehouseId: warehouse.value,
      lotId: null,
      locationId: null,
      quantity: 5,
      version: 1,
    }),
  ]);

  // Una pagina vacia se lee como el final: con un cursor que no existe, el que recorre el articulo se
  // quedaria con media lista y sin senal de que le falta el resto.
  await assert.rejects(
    () =>
      reader.findByArticleAfter(
        article,
        {
          articleId: article,
          warehouseId: warehouse,
          lotId: new LotId('LOT-UNKNOWN'),
          locationId: null,
        },
        10,
      ),
    (error) =>
      error.name === 'UnknownStockCursorError' &&
      error.message ===
        'there is no stock for article ART-1, warehouse WH-1, lot LOT-UNKNOWN and location none: the reading cannot continue from it',
  );
});
