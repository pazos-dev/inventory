import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import {
  ArticleId,
  CompanyId,
  Movement,
  MovementCommands,
  Stock,
  StockRebuild,
  WarehouseId,
} from '@pazos-dev/inventory-core';

import {
  InventoryDb,
  PgMovementWriter,
  PgSession,
  PgStockRepository,
  PgUnitOfWork,
} from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedLocation, seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
// Dos empresas sobre la misma base y con los mismos codigos de almacen: lo unico que las separa es el
// alcance, que es justo lo que estas pruebas miden.
const ALFA = new CompanyId('company-window-alfa');
const BETA = new CompanyId('company-window-beta');

after(async () => {
  await pool.end();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const occurredAt = new Date('2026-01-15T10:00:00.000Z');
const pair = { articleId: new ArticleId('ART-1'), warehouseId: new WarehouseId('WH-1') };

// Puertos de otros modulos: el articulo se sigue por lote y la ubicacion existe en el almacen.
const articles = { company: BETA, describe: async () => ({ exists: true, lotPolicy: 'required' }) };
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

  for (const company of [ALFA, BETA]) {
    await seedWarehouse(pool, company, 'WH-1', 'Central');
    await seedLocation(pool, company, {
      id: 'LOC-1',
      warehouseId: 'WH-1',
      segments: ['A', '1'],
      code: 'LOC-1',
    });
  }
}

/** Un movimiento ya registrado de la empresa, con la existencia que produce, para tener historial. */
async function history(company, id, quantity) {
  const session = new PgSession(pool, company, TEST_APPLICATION_ROLE);

  await new PgMovementWriter(session).insert(
    new Movement({
      id,
      articleId: 'ART-1',
      reason: 'purchase',
      originWarehouseId: null,
      destinationWarehouseId: 'WH-1',
      destinationLotId: 'LOT-1',
      destinationLocationId: 'LOC-1',
      quantity,
      occurredAt,
    }),
  );
  await new PgStockRepository(session).saveMany([
    new Stock({
      articleId: 'ART-1',
      warehouseId: 'WH-1',
      lotId: 'LOT-1',
      locationId: 'LOC-1',
      quantity,
      version: 1,
    }),
  ]);
}

test('a rebuild of one company does not wait for a registration of another', async () => {
  await seed();

  const alfa = InventoryDb.fromPool(pool, ALFA.value, { applicationRole: TEST_APPLICATION_ROLE });
  const betaSession = new PgSession(pool, BETA, TEST_APPLICATION_ROLE);
  const betaStocks = new PgStockRepository(betaSession);
  const betaMovements = new PgMovementWriter(betaSession);
  const paused = gate();

  // El registro de BETA se detiene con su hecho ya inserto y sin commitear: es la transaccion en vuelo
  // que un `lock table` dejaba esperando a la reconstruccion de cualquier empresa.
  const pausing = {
    insert: async (movement) => {
      const insertion = await betaMovements.insert(movement);
      paused.open();
      await paused.held;
      return insertion;
    },
  };

  const registration = MovementCommands.register(
    dependencies(betaStocks, pausing, new PgUnitOfWork(betaSession)),
    purchase('MOV-BETA', 5),
  );
  await paused.reached;

  let rebuilt = false;
  const rebuilding = StockRebuild.run(alfa.stockRebuildDependencies()).then((result) => {
    rebuilt = true;
    return result;
  });

  let advanced = false;
  try {
    await sleep(300);
    advanced = rebuilt;
  } finally {
    // La pausa se suelta siempre: una guarda que falla no puede dejar la transaccion abierta.
    paused.release();
  }

  const [recorded, result] = await Promise.all([registration, rebuilding]);

  assert.equal(
    advanced,
    true,
    'the window of ALFA cannot wait for a registration that belongs to BETA',
  );
  assert.equal(recorded.status, 'recorded');
  assert.equal(result.movements, 0);
});

test('a registration of another company does not wait for the rebuild window', async () => {
  await seed();
  await history(ALFA, 'MOV-ALFA', 2);

  const alfa = InventoryDb.fromPool(pool, ALFA.value, { applicationRole: TEST_APPLICATION_ROLE });
  const paused = gate();
  const pausing = {
    run: (work, request) =>
      alfa.unitOfWork.run(async () => {
        paused.open();
        await paused.held;
        return work();
      }, request),
  };

  // La ventana de ALFA abierta y sin trabajo adentro: es la ventana que un `lock table` volvia global.
  const rebuilding = StockRebuild.run({
    ...alfa.stockRebuildDependencies(),
    unitOfWork: pausing,
  });
  await paused.reached;

  const beta = InventoryDb.fromPool(pool, BETA.value, { applicationRole: TEST_APPLICATION_ROLE });
  let registered = false;
  const registration = MovementCommands.register(
    beta.movementDependencies(articles),
    purchase('MOV-BETA', 5),
  ).then((result) => {
    registered = true;
    return result;
  });

  let advanced = false;
  try {
    await sleep(300);
    advanced = registered;
  } finally {
    paused.release();
  }

  const [rebuilt, recorded] = await Promise.all([rebuilding, registration]);

  assert.equal(advanced, true, 'a registration of BETA cannot wait behind the window of ALFA');
  assert.equal(recorded.status, 'recorded');
  assert.equal(rebuilt.movements, 1);
});

// La direccion que importa para la ventana: la reconstruccion de ALFA espera la escritura en vuelo de
// ALFA y la ve. Sin la ventana compartida del lado que escribe, la reconstruccion no espera, no ve el
// hecho y la proyeccion queda sin el.
test('a registration in flight of the company delays its rebuild and lands in the projection', async () => {
  await seed();

  const alfa = InventoryDb.fromPool(pool, ALFA.value, { applicationRole: TEST_APPLICATION_ROLE });
  const session = new PgSession(pool, ALFA, TEST_APPLICATION_ROLE);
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
    // El registro corre sobre la misma sesion que su repositorio: la pausa con el par tomado tiene que
    // ser adentro de la transaccion del registro, o el bloqueo que se observa es de otro.
    dependencies(pausing, new PgMovementWriter(session), new PgUnitOfWork(session)),
    purchase('MOV-ALFA', 5),
  );
  await paused.reached;

  let rebuilt = false;
  const rebuilding = StockRebuild.run(alfa.stockRebuildDependencies()).then((result) => {
    rebuilt = true;
    return result;
  });

  let waited = false;
  try {
    await sleep(300);
    waited = !rebuilt;
  } finally {
    paused.release();
  }

  const [recorded, result] = await Promise.all([registration, rebuilding]);
  const projected = await alfa.stocks.reader.findByArticle(pair.articleId, { limit: 10, offset: 0 });

  assert.equal(waited, true, 'the window has to wait for a registration of its own company');
  assert.equal(recorded.status, 'recorded');
  assert.equal(result.movements, 1);
  assert.deepEqual(
    projected.map((stock) => stock.quantity.value),
    [5],
    'the movement the window waited for has to be in the rebuilt projection',
  );
});

// Las dos empresas avanzan a la vez: es exactamente lo que el `lock table` de la ventana no permitia.
test('two companies rebuild at the same time', async () => {
  await seed();
  await history(ALFA, 'MOV-ALFA', 2);
  await history(BETA, 'MOV-BETA', 7);

  const holdOpen = gate();
  const alfa = InventoryDb.fromPool(pool, ALFA.value, { applicationRole: TEST_APPLICATION_ROLE });
  const beta = InventoryDb.fromPool(pool, BETA.value, { applicationRole: TEST_APPLICATION_ROLE });
  const pausing = {
    run: (work, request) =>
      alfa.unitOfWork.run(async () => {
        holdOpen.open();
        await holdOpen.held;
        return work();
      }, request),
  };

  const alfaRebuild = StockRebuild.run({
    ...alfa.stockRebuildDependencies(),
    unitOfWork: pausing,
  });
  await holdOpen.reached;

  let betaRebuilt = false;
  const betaRebuild = StockRebuild.run(beta.stockRebuildDependencies()).then((result) => {
    betaRebuilt = true;
    return result;
  });

  let advanced = false;
  try {
    await sleep(300);
    advanced = betaRebuilt;
  } finally {
    holdOpen.release();
  }

  const [alfaResult, betaResult] = await Promise.all([alfaRebuild, betaRebuild]);

  assert.equal(advanced, true, 'the two companies cannot take turns on one table lock');
  assert.equal(alfaResult.movements, 1);
  assert.equal(betaResult.movements, 1);
});
