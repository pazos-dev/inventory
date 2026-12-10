import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';

import { CompanyId, Stock, StockRebuild } from '@pazos-dev/inventory-core';

import { InventoryDb } from '../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from './support/database.mjs';
import { seedLocation, seedWarehouse } from './support/seed.mjs';

// Aislamiento medido con el rol de la aplicacion, que no es el dueno de las tablas: `enable` y no
// `force` deja al dueno fuera de las politicas, asi que una prueba que corre como el mide el filtro de
// cada consulta y nada mas. Aca se mide la politica, que es la red de la capa de abajo: ninguna
// consulta de estos casos filtra por empresa cuando quiere medir la red, se apoya en ella.
const ALFA = 'app-role-alfa';
const BETA = 'app-role-beta';
const APP_ROLE = 'inventory_app_role_contract';

const pool = createPool();
const alfa = InventoryDb.fromPool(pool, ALFA, { applicationRole: TEST_APPLICATION_ROLE });
const beta = InventoryDb.fromPool(pool, BETA, { applicationRole: TEST_APPLICATION_ROLE });
// Una sola conexion: es la unica forma de que la segunda empresa caiga en el cliente de la primera y
// que una variable pegada al pool se note.
const single = createPool(1);

function asApp(scope, work, options = {}) {
  return scope.session.transaction(
    options.isolation,
    async () => {
      await scope.session.query(`set local role ${APP_ROLE}`);

      return work();
    },
    options.exclusive === true,
  );
}

before(async () => {
  await resetDatabase(pool);

  await pool.query(`do $$ begin
    if not exists (select from pg_roles where rolname = '${APP_ROLE}') then
      create role ${APP_ROLE} nologin;
    end if;
  end $$`);
  await pool.query(`grant usage on schema public to ${APP_ROLE}`);
  await pool.query(
    `grant select, insert, update, delete on
       warehouse, location, movement, stock, stock_minimum, reservation
     to ${APP_ROLE}`,
  );
  await pool.query(`grant usage, select on all sequences in schema public to ${APP_ROLE}`);
});

after(async () => {
  await single.end();
  await pool.end();
});

async function seedBoth() {
  await resetDatabase(pool);

  for (const company of [new CompanyId(ALFA), new CompanyId(BETA)]) {
    await seedWarehouse(pool, company, 'WH-1', 'Central');
    await seedLocation(pool, company, {
      id: 'LOC-1',
      warehouseId: 'WH-1',
      segments: ['A', '1'],
      code: 'LOC-1',
    });
  }
}

test('the policy rejects a write of a row that belongs to another company', async () => {
  await seedBoth();

  await assert.rejects(
    () =>
      asApp(alfa, () =>
        alfa.session.query("insert into warehouse (company_id, id, name) values ($1, 'WH-X', 'X')", [
          BETA,
        ]),
      ),
    (error) => error.code === '42501',
  );

  const { rows } = await pool.query("select company_id from warehouse where id = 'WH-X'");
  assert.deepEqual(rows, []);
});

test('a query that forgets the company still cannot reach the rows of the other', async () => {
  await seedBoth();
  for (const company of [ALFA, BETA]) {
    await pool.query("insert into warehouse (company_id, id, name) values ($1, 'WH-Z', 'Z')", [
      company,
    ]);
  }

  const filtered = await asApp(alfa, async () => {
    const read = await alfa.session.query(
      'select company_id, count(*)::int as n from warehouse group by company_id',
    );
    // Sin `where company_id`: la que acota es la politica.
    const written = await alfa.session.query("update warehouse set name = 'hacked'");
    const removed = await alfa.session.query("delete from warehouse where id = 'WH-Z'");

    return { read: read.rows, written: written.rowCount, removed: removed.rowCount };
  });

  assert.deepEqual(filtered.read, [{ company_id: ALFA, n: 2 }]);
  assert.equal(filtered.written, 2);
  assert.equal(filtered.removed, 1);

  // La otra empresa queda entera: sus dos almacenes, con su nombre.
  const { rows } = await pool.query(
    'select company_id, id, name from warehouse order by company_id, id',
  );
  assert.deepEqual(rows, [
    { company_id: ALFA, id: 'WH-1', name: 'hacked' },
    { company_id: BETA, id: 'WH-1', name: 'Central' },
    { company_id: BETA, id: 'WH-Z', name: 'Z' },
  ]);
});

test('the company set for a transaction does not stay on the pooled connection', async () => {
  await seedBoth();

  const fromAlfa = InventoryDb.fromPool(single, ALFA, { applicationRole: TEST_APPLICATION_ROLE });
  const fromBeta = InventoryDb.fromPool(single, BETA, { applicationRole: TEST_APPLICATION_ROLE });

  assert.deepEqual(
    (await asApp(fromAlfa, () => fromAlfa.warehouses.reader.list({ limit: 10, offset: 0 }))).map(
      (warehouse) => warehouse.name,
    ),
    ['Central'],
  );

  const { rows } = await single.query("select current_setting('app.company_id', true) as company");
  assert.notEqual(rows[0].company, ALFA);

  // La empresa siguiente tiene que ver lo suyo aunque la conexion sea la misma.
  const listedByBeta = await asApp(fromBeta, async () => {
    const own = await fromBeta.warehouses.reader.list({ limit: 10, offset: 0 });

    return {
      own: own.map((warehouse) => warehouse.name),
      alfa: (
        await fromBeta.session.query(
          "update warehouse set name = 'beta-ve-alfa' where company_id = $1 returning id",
          [ALFA],
        )
      ).rowCount,
    };
  });

  assert.deepEqual(listedByBeta.own, ['Central']);
  assert.equal(listedByBeta.alfa, 0);
});

test('a nested transaction cannot change the company of its scope', async () => {
  await seedBoth();
  const other = new CompanyId(BETA);

  await assert.rejects(
    () =>
      alfa.session.transaction(undefined, () =>
        alfa.session.transaction(undefined, () => undefined, false, other),
      ),
    /a nested one cannot be scoped to/,
  );
});

test('the stock identity with a null lot and location is per company', async () => {
  await seedBoth();
  const identity = { articleId: 'ART-1', warehouseId: 'WH-1', lotId: null, locationId: null };

  await alfa.stocks.repository.saveMany([new Stock({ ...identity, quantity: 5, version: 1 })]);
  await beta.stocks.repository.saveMany([new Stock({ ...identity, quantity: 7, version: 1 })]);
  // La segunda escritura de la misma empresa continua la version que dejo la primera.
  await alfa.stocks.repository.saveMany([new Stock({ ...identity, quantity: 4, version: 2 })]);

  const { rows } = await pool.query('select company_id, quantity from stock order by company_id');
  assert.deepEqual(rows, [
    { company_id: ALFA, quantity: 4 },
    { company_id: BETA, quantity: 7 },
  ]);
});

test('a rebuild of one company leaves the projection of the other untouched under RLS', async () => {
  await seedBoth();
  const identity = { articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-1', locationId: 'LOC-1' };

  await alfa.stocks.repository.saveMany([new Stock({ ...identity, quantity: 3, version: 1 })]);
  await beta.stocks.repository.saveMany([new Stock({ ...identity, quantity: 99, version: 1 })]);

  // La ventana exclusiva de una empresa y el borrado de la proyeccion, con el rol de la aplicacion.
  const rebuilt = await asApp(alfa, () => StockRebuild.run(alfa.stockRebuildDependencies()), {
    isolation: 'snapshot',
    exclusive: true,
  });

  assert.equal(rebuilt.stocks.length, 0);

  const { rows } = await pool.query('select company_id, quantity from stock order by company_id');
  assert.deepEqual(rows, [{ company_id: BETA, quantity: 99 }]);
});

test('a system facade neither reads nor writes through its ports', async () => {
  await seedBoth();
  const system = InventoryDb.fromPoolSystem(pool);

  await assert.rejects(
    () => system.warehouses.reader.list({ limit: 10, offset: 0 }),
    /no company scope/,
  );
  assert.throws(() => system.stockRebuildDependencies(), /no company scope/);
});
