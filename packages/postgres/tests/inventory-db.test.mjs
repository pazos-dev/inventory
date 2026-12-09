import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, Stock } from '@pazos-dev/inventory-core';

import { InventoryDb, PgSession } from '../dist/index.js';
import { createPool, databaseUrl, resetDatabase } from './support/database.mjs';
import { seedWarehouse } from './support/seed.mjs';

const pool = createPool();

after(async () => {
  await pool.end();
});

function stock(quantity) {
  return new Stock({
    articleId: 'ART-1',
    warehouseId: 'WH-1',
    lotId: null,
    locationId: null,
    quantity,
  });
}

test('the facade hands over every port on the session it was built with', async () => {
  await resetDatabase(pool);
  await seedWarehouse(pool, 'WH-1', 'Central');

  const db = InventoryDb.fromSession(new PgSession(pool));

  // Escribe y lee por la fachada: si algun puerto se hubiera armado con otra sesion, la existencia
  // escrita no aparecería en la lectura.
  await db.stocks.repository.saveMany([stock(5)]);
  const stored = await db.stocks.reader.findByArticle(new ArticleId('ART-1'));

  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.quantity.value, 5);

  const warehouses = await db.warehouses.reader.list({ limit: 10, offset: 0 });

  assert.deepEqual(
    warehouses.map((warehouse) => warehouse.id.value),
    ['WH-1'],
  );
});

test('the facade hands the core the dependencies of a registration', async () => {
  const db = InventoryDb.fromSession(new PgSession(pool));
  const articles = { describe: async () => ({ exists: true, lotPolicy: 'optional' }) };

  const dependencies = db.movementDependencies(articles);

  // Las ocho claves son las que `MovementDependencies` declara; el catalogo es el que se le paso.
  assert.deepEqual(Object.keys(dependencies).sort(), [
    'articles',
    'locations',
    'minimums',
    'movements',
    'reservationWriter',
    'reservations',
    'stocks',
    'unitOfWork',
  ]);
  assert.equal(dependencies.articles, articles);
  assert.equal(dependencies.unitOfWork, db.unitOfWork);
  assert.equal(dependencies.stocks, db.stocks.repository);
});

test('a borrowed pool survives closing the facade', async () => {
  const db = InventoryDb.fromPool(pool);

  await db.close();

  // El pool no lo abrio la fachada: cerrarla no puede dejar sin base a quien se lo presto.
  const { rows } = await pool.query('select 1 as one');

  assert.equal(rows[0].one, 1);
});

test('a pool the facade opened is closed with it', async () => {
  const db = InventoryDb.connect({ connectionString: databaseUrl, max: 2 });

  await db.close();

  await assert.rejects(db.session.query('select 1'));
});
