import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, CompanyId, LocationId, Stock, WarehouseId } from '@pazos-dev/inventory-core';

import { InventoryDb, PgSession } from '../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, databaseUrl, resetDatabase } from './support/database.mjs';
import { seedLocation, seedWarehouse } from './support/seed.mjs';

const pool = createPool();
// La empresa es el alcance de la instancia: toda fachada de esta suite se arma con la misma.
const COMPANY = new CompanyId('facade-contract');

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
    // La primera escritura de una identidad lleva la version uno.
    version: 1,
  });
}

test('the ports the facade hands over share one session', async () => {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  await seedLocation(pool, COMPANY, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['A', '1'],
    code: 'LOC-1',
  });

  const db = InventoryDb.fromSession(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE));

  // Escribe y lee por la fachada: si algun puerto se hubiera armado con otra sesion, la existencia
  // escrita no aparecería en la lectura.
  await db.stocks.repository.saveMany([stock(5)]);
  const stored = await db.stocks.reader.findByArticle(new ArticleId('ART-1'), {
    limit: 10,
    offset: 0,
  });

  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.quantity.value, 5);

  const warehouses = await db.warehouses.reader.list({ limit: 10, offset: 0 });

  assert.deepEqual(
    warehouses.map((warehouse) => warehouse.id.value),
    ['WH-1'],
  );

  // Otro grupo de puertos, la misma sesion: el directorio de ubicaciones responde por la sesion que
  // armo la fachada y no por una propia.
  assert.equal(
    await db.locations.directory.existsIn(new WarehouseId('WH-1'), new LocationId('LOC-1')),
    true,
  );
});

test('the facade hands the core the dependencies of a registration', async () => {
  const db = InventoryDb.fromSession(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE));
  const articles = { company: COMPANY, describe: async () => ({ exists: true, lotPolicy: 'optional' }) };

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
  const db = InventoryDb.fromPool(pool, COMPANY.value, { applicationRole: TEST_APPLICATION_ROLE });

  await db.close();

  // El pool no lo abrio la fachada: cerrarla no puede dejar sin base a quien se lo presto.
  const { rows } = await pool.query('select 1 as one');

  assert.equal(rows[0].one, 1);
});

test('a pool the facade opened is closed with it', async () => {
  const db = InventoryDb.connect(
    { connectionString: databaseUrl, max: 2 },
    COMPANY.value,
    { applicationRole: TEST_APPLICATION_ROLE },
  );

  await db.close();

  await assert.rejects(db.session.query('select 1'));
});

test('a facade from connect bounds the statement by default', async () => {
  const db = InventoryDb.connect(databaseUrl, COMPANY.value, {
    applicationRole: TEST_APPLICATION_ROLE,
  });

  const { rows } = await db.session.query('show statement_timeout');

  // Sin default, una consulta puede quedarse con su cliente para siempre.
  assert.equal(rows[0].statement_timeout, '30s');

  await db.close();
});

test('the caller overrides the default statement timeout', async () => {
  const db = InventoryDb.connect(
    { connectionString: databaseUrl, statement_timeout: 5000 },
    COMPANY.value,
    { applicationRole: TEST_APPLICATION_ROLE },
  );

  const { rows } = await db.session.query('show statement_timeout');

  assert.equal(rows[0].statement_timeout, '5s');

  await db.close();
});

test('a connection that does not answer is cut instead of waiting forever', async () => {
  const db = InventoryDb.connect(
    {
      // Direccion reservada que no enruta: la conexion se queda esperando y solo el timeout la corta.
      connectionString: 'postgres://postgres@240.0.0.1:5432/inventory_test',
      connectionTimeoutMillis: 1,
    },
    COMPANY.value,
    { applicationRole: TEST_APPLICATION_ROLE },
  );

  await assert.rejects(db.session.query('select 1'));

  await db.close();
});

test('a connection string configures the facade, and closing it twice is a no-op', async () => {
  const db = InventoryDb.connect(databaseUrl, COMPANY.value, {
    applicationRole: TEST_APPLICATION_ROLE,
  });

  const { rows } = await db.session.query('select 1 as one');

  assert.equal(rows[0].one, 1);

  await db.close();
  await db.close();

  // El segundo cierre no puede terminar dos veces el mismo pool: `pg` responde con un error y el
  // `finally` de un apagado ya hecho lo convertiria en un rechazo que nadie espera.
  await assert.rejects(db.session.query('select 1'));
});
