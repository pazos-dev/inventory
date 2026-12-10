import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';

import { CompanyId } from '@pazos-dev/inventory-core';
import { Pool } from 'pg';

import { InventoryDb } from '../dist/index.js';
import { createPool, databaseUrl, resetDatabase } from './support/database.mjs';
import { seedWarehouse } from './support/seed.mjs';

// `schema/07-row-level-security.sql` usa `enable` y no `force`, asi que el dueno de las tablas no esta
// sujeto a las politicas: es lo que la reconstruccion global necesita y, al mismo tiempo, el unico rol
// con el que una instancia acotada pierde la segunda capa sin que nada falle. Estos casos miden el
// guardia que corta esa combinacion, y que un rol ajeno al dueno sigue funcionando.
const COMPANY = 'application-role-engine';
const APP_ROLE = 'inventory_app_role_engine';

const owner = createPool();
let app;

before(async () => {
  await resetDatabase(owner);
  await seedWarehouse(owner, new CompanyId(COMPANY), 'WH-1', 'Central');

  // `login` para poder conectar como otro rol: el cluster descartable se crea con `--auth=trust`, asi
  // que alcanza con el nombre. Los grants son los que un despliegue tiene que dar (README).
  await owner.query(`do $$ begin
    if not exists (select from pg_roles where rolname = '${APP_ROLE}') then
      create role ${APP_ROLE} login;
    end if;
  end $$`);
  await owner.query(`grant usage on schema public to ${APP_ROLE}`);
  await owner.query(
    `grant select, insert, update, delete on
       warehouse, location, movement, stock, stock_minimum, reservation
     to ${APP_ROLE}`,
  );
  await owner.query(`grant usage, select on all sequences in schema public to ${APP_ROLE}`);

  const url = new URL(databaseUrl);
  url.username = APP_ROLE;
  app = new Pool({ connectionString: url.toString() });
});

after(async () => {
  await app.end();
  await owner.end();
});

const isApplicationRoleReachesAll = (error) => {
  assert.equal(error.name, 'ApplicationRoleReachesAllError');

  return true;
};

test('a scoped engine armed with the owner role refuses its first transaction', async () => {
  const db = InventoryDb.fromPool(owner, COMPANY);

  await assert.rejects(() => db.warehouses.reader.list({ limit: 10, offset: 0 }), isApplicationRoleReachesAll);
});

test('a scoped engine it opened itself refuses too, and close still works', async () => {
  const db = InventoryDb.connect(databaseUrl, COMPANY);

  try {
    await assert.rejects(() => db.warehouses.reader.list({ limit: 10, offset: 0 }), isApplicationRoleReachesAll);
  } finally {
    await db.close();
  }
});

test('the refusal leaves the pool usable and repeats without querying again', async () => {
  const db = InventoryDb.fromPool(owner, COMPANY);

  await assert.rejects(() => db.warehouses.reader.list({ limit: 10, offset: 0 }), isApplicationRoleReachesAll);
  await assert.rejects(() => db.warehouses.reader.list({ limit: 10, offset: 0 }), isApplicationRoleReachesAll);

  const { rows } = await owner.query('select 1 as one');
  assert.deepEqual(rows, [{ one: 1 }]);
});

test('a scoped engine armed with a non-owner role works', async () => {
  const db = InventoryDb.fromPool(app, COMPANY);
  const warehouses = await db.warehouses.reader.list({ limit: 10, offset: 0 });

  assert.deepEqual(
    warehouses.map((warehouse) => warehouse.name),
    ['Central'],
  );
});

test("'not-checked' keeps the engine usable from the owner role", async () => {
  const db = InventoryDb.fromPool(owner, COMPANY, { applicationRole: 'not-checked' });
  const warehouses = await db.warehouses.reader.list({ limit: 10, offset: 0 });

  assert.deepEqual(
    warehouses.map((warehouse) => warehouse.name),
    ['Central'],
  );
});

test('the system engine is never checked: maintenance needs the owner role', async () => {
  const summaries = await InventoryDb.fromPoolSystem(owner).rebuildAll();

  assert.deepEqual(
    summaries.map((summary) => summary.company.value),
    [COMPANY],
  );
});

test('the refusal comes before the company window', async () => {
  // Con la ventana de la empresa tomada, un guardia que corriera despues esperaria el bloqueo y el
  // rechazo llegaria por el `statement_timeout` en vez de por el rol: este caso mide el orden.
  const windowed = new Pool({ connectionString: databaseUrl, statement_timeout: 5000 });
  const holder = await owner.connect();

  await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [
    `inventory-company:${COMPANY}`,
  ]);

  try {
    const db = InventoryDb.fromPool(windowed, COMPANY);
    const started = Date.now();

    await assert.rejects(() => db.warehouses.reader.list({ limit: 10, offset: 0 }), isApplicationRoleReachesAll);
    assert.ok(Date.now() - started < 2000, 'el rechazo no puede esperar a la ventana de la empresa');
  } finally {
    await holder.query('select pg_advisory_unlock(hashtextextended($1, 0))', [
      `inventory-company:${COMPANY}`,
    ]);
    holder.release();
    await windowed.end();
  }
});

test('a refusal releases its client back to the pool', async () => {
  const single = createPool(1);

  try {
    const db = InventoryDb.fromPool(single, COMPANY);

    await assert.rejects(() => db.warehouses.reader.list({ limit: 10, offset: 0 }), isApplicationRoleReachesAll);

    // Un cliente retenido por el rechazo dejaria el pool de una sola conexion sin nada que prestar.
    assert.equal(single.idleCount, 1);
    assert.equal(single.waitingCount, 0);
    assert.deepEqual((await single.query('select 1 as one')).rows, [{ one: 1 }]);
  } finally {
    await single.end();
  }
});

test('concurrent first transactions share the check and are all refused', async () => {
  const db = InventoryDb.fromPool(owner, COMPANY);

  const settled = await Promise.allSettled(
    Array.from({ length: 4 }, () => db.warehouses.reader.list({ limit: 10, offset: 0 })),
  );

  assert.deepEqual(
    settled.map((result) => (result.status === 'rejected' ? result.reason.name : 'ok')),
    Array(4).fill('ApplicationRoleReachesAllError'),
  );
  assert.deepEqual((await owner.query('select 1 as one')).rows, [{ one: 1 }]);
});
