import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import {
  ArticleId,
  CompanyId,
  MovementCommands,
  StockRebuild,
  WarehouseId,
} from '@pazos-dev/inventory-core';

import {
  PgMovementReader,
  PgMovementWriter,
  PgSession,
  PgStockRepository,
  PgUnitOfWork,
} from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedLocation, seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('registration-window-contract');

after(async () => {
  await pool.end();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const occurredAt = new Date('2026-01-15T10:00:00.000Z');
const pair = { articleId: new ArticleId('ART-1'), warehouseId: new WarehouseId('WH-1') };

// Puertos de otros modulos: el articulo se sigue por lote y la ubicacion existe en el almacen.
const articles = { company: COMPANY, describe: async () => ({ exists: true, lotPolicy: 'required' }) };
const minimums = { findMany: async () => [] };
const reservations = {
  findById: async () => null,
  findActiveFor: async () => [],
  findByReference: async () => [],
};
const reservationWriter = {
  insert: async () => ({ status: 'inserted' }),
  updateStatus: async () => false,
};
const locations = { existsIn: async () => true };

function purchase(id, quantity) {
  return {
    id,
    articleId: 'ART-1',
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: 'WH-1',
    destinationLotId: 'LOT-1',
    destinationLocationId: 'LOC-1',
    quantity,
    occurredAt,
  };
}

function dependencies(stocks, movements, unitOfWork) {
  return {
    stocks,
    movements,
    articles,
    minimums,
    reservations,
    reservationWriter,
    locations,
    unitOfWork,
  };
}

/** Dos promesas: una avisa que el punto se alcanzo, la otra lo suelta. */
function gate() {
  let open;
  let release;
  const reached = new Promise((resolve) => (open = resolve));
  const held = new Promise((resolve) => (release = resolve));

  return { reached, held, open: () => open(), release: () => release() };
}

async function seed() {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  await seedLocation(pool, COMPANY, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['A', '1'],
    code: 'LOC-1',
  });
}

function rebuild(session, unitOfWork = new PgUnitOfWork(session)) {
  return StockRebuild.run({
    movements: new PgMovementReader(session),
    stocks: new PgStockRepository(session),
    unitOfWork,
  });
}

test('a rebuild that starts while a registration holds its pair waits for it and reads its movement', async () => {
  await seed();
  const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const stocks = new PgStockRepository(session);
  const paused = gate();
  // El bloqueo es del adaptador real: lo unico que se agrega es la pausa con el par ya tomado.
  const pausing = {
    lockByPairs: async (pairs) => {
      await stocks.lockByPairs(pairs);
      paused.open();
      await paused.held;
    },
    findByPairs: (pairs) => stocks.findByPairs(pairs),
    saveMany: (batch) => stocks.saveMany(batch),
  };

  const registration = MovementCommands.register(
    dependencies(pausing, new PgMovementWriter(session), new PgUnitOfWork(session)),
    purchase('MOV-A', 5),
  );
  await paused.reached;

  let windowDone = false;
  const rebuildRun = rebuild(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE)).then((result) => {
    windowDone = true;
    return result;
  });

  let waited = false;
  try {
    await sleep(300);
    waited = !windowDone;
  } finally {
    // La pausa se suelta siempre: una guarda que falla no puede dejar la transaccion abierta.
    paused.release();
  }

  const [recorded, rebuilt] = await Promise.all([registration, rebuildRun]);
  const stored = await stocks.findByPairs([pair]);

  assert.equal(waited, true, 'the window has to wait for the registration in flight');
  assert.equal(recorded.status, 'recorded');
  assert.equal(rebuilt.movements, 1);
  assert.deepEqual(
    stored.map((stock) => stock.quantity.value),
    [5],
  );
});

test('a registration that starts inside a rebuild window waits for it and the sum survives', async () => {
  await seed();
  const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const stocks = new PgStockRepository(session);
  const windowSession = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const paused = gate();
  const pausing = {
    run: (work, request) =>
      new PgUnitOfWork(windowSession).run(async () => {
        paused.open();
        await paused.held;
        return work();
      }, request),
  };

  const rebuildRun = rebuild(windowSession, pausing);
  await paused.reached;

  let registrationDone = false;
  const registration = MovementCommands.register(
    dependencies(stocks, new PgMovementWriter(session), new PgUnitOfWork(session)),
    purchase('MOV-B', 5),
  ).then((result) => {
    registrationDone = true;
    return result;
  });

  let waited = false;
  try {
    await sleep(300);
    waited = !registrationDone;
  } finally {
    paused.release();
  }

  const [rebuilt, recorded] = await Promise.all([rebuildRun, registration]);
  const stored = await stocks.findByPairs([pair]);

  assert.equal(
    waited,
    true,
    'the registration cannot insert its movement while the window holds the tables',
  );
  assert.equal(rebuilt.movements, 0);
  assert.equal(recorded.status, 'recorded');
  assert.deepEqual(
    stored.map((stock) => stock.quantity.value),
    [5],
  );
});
