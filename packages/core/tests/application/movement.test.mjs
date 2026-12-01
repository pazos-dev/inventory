import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Movement,
  MovementError,
  MovementUseCases,
  Stock,
  StockError,
} from '../../dist/index.js';

const occurredAt = new Date('2026-01-15T10:00:00.000Z');

const enteringDto = {
  id: 'MOV-1',
  articleId: 'ART-1',
  originWarehouseId: null,
  destinationWarehouseId: ' WH-1 ',
  quantity: 10,
  occurredAt,
};

/** Doble del catalogo: solo sabe si el articulo existe. */
function createCatalog(known = ['ART-1']) {
  const ids = new Set(known);
  return {
    exists: async (id) => ids.has(id.value),
  };
}

/**
 * Dobles de las existencias y del historial, mas la unidad de trabajo que las contiene.
 *
 * Los `save` fallan si se los llama fuera de `run`: la unica forma de escribir es adentro de la
 * transaccion, y un caso de uso que escriba afuera rompe el test. La unidad de trabajo falsa
 * restaura el estado previo si el trabajo falla, como la transaccion del adaptador.
 */
function createLedger(initial = []) {
  const key = (articleId, warehouseId) => `${articleId}|${warehouseId}`;
  const transaction = { depth: 0 };
  let stocks = new Map(
    initial.map((stock) => [key(stock.articleId.value, stock.warehouseId.value), stock]),
  );
  let movements = new Map();

  const stockStore = {
    find: async (articleId, warehouseId) =>
      stocks.get(key(articleId.value, warehouseId.value)) ?? null,
    save: async (stock) => {
      assert.ok(transaction.depth > 0, 'a stock is only written inside the unit of work');
      stocks.set(key(stock.articleId.value, stock.warehouseId.value), stock);
    },
    get: (articleId, warehouseId) => stocks.get(key(articleId, warehouseId)) ?? null,
    size: () => stocks.size,
    snapshot: () => new Map(stocks),
    restore: (snapshot) => {
      stocks = new Map(snapshot);
    },
  };

  const movementStore = {
    findById: async (id) => movements.get(id.value) ?? null,
    save: async (movement) => {
      assert.ok(transaction.depth > 0, 'a movement is only written inside the unit of work');
      movements.set(movement.id.value, movement);
    },
    get: (id) => movements.get(id),
    size: () => movements.size,
    snapshot: () => new Map(movements),
    restore: (snapshot) => {
      movements = new Map(snapshot);
    },
  };

  const unitOfWork = {
    run: async (work) => {
      const snapshots = [stockStore.snapshot(), movementStore.snapshot()];
      transaction.depth += 1;
      try {
        return await work();
      } catch (error) {
        stockStore.restore(snapshots[0]);
        movementStore.restore(snapshots[1]);
        throw error;
      } finally {
        transaction.depth -= 1;
      }
    },
  };

  return { stocks: stockStore, movements: movementStore, unitOfWork };
}

function deps(initialStocks = [], knownArticles = ['ART-1']) {
  const ledger = createLedger(initialStocks);
  return { ...ledger, articles: createCatalog(knownArticles) };
}

function register(d, dto) {
  return MovementUseCases.register(d.movements, d.stocks, d.articles, d.unitOfWork, dto);
}

test('an inbound movement creates the stock at zero and increases it', async () => {
  const d = deps();

  const result = await register(d, enteringDto);

  assert.equal(result.status, 'recorded');
  assert.ok(result.movement instanceof Movement);
  assert.equal(result.movement.kind, 'inbound');
  assert.equal(result.stocks.length, 1);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
  assert.equal(d.movements.get('MOV-1').kind, 'inbound');
});

test('an outbound movement decreases the stock of its warehouse', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
  ]);

  const result = await register(d, {
    ...enteringDto,
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(result.movement.kind, 'outbound');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 6);
});

test('a transfer moves the quantity from the origin to the destination', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 3 }),
  ]);

  const result = await register(d, {
    ...enteringDto,
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(result.movement.kind, 'transfer');
  assert.equal(result.stocks.length, 2);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 6);
  assert.equal(d.stocks.get('ART-1', 'WH-2').quantity.value, 7);
});

test('a movement without enough stock is rejected and stores nothing', async () => {
  const d = deps([new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 3 })]);

  await assert.rejects(
    register(d, {
      ...enteringDto,
      originWarehouseId: 'WH-1',
      destinationWarehouseId: null,
      quantity: 5,
    }),
    (error) =>
      error instanceof StockError &&
      error.name === 'InsufficientStockError' &&
      error.message === 'insufficient stock: available 3, requested 5',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 3);
});

test('a movement of an unknown article is rejected before touching the stock', async () => {
  const d = deps([], []);

  await assert.rejects(
    register(d, enteringDto),
    (error) =>
      error instanceof MovementError &&
      error.name === 'UnknownMovementArticleError' &&
      error.message === 'the movement article does not exist',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test('recording the same movement twice does not apply it twice', async () => {
  const d = deps();

  const first = await register(d, enteringDto);
  const second = await register(d, enteringDto);

  assert.equal(first.status, 'recorded');
  assert.equal(second.status, 'alreadyRecorded');
  assert.equal(second.movement.id.value, 'MOV-1');
  assert.equal(d.movements.size(), 1);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
});

test('two concurrent registrations of the same movement apply it once', async () => {
  const d = deps();
  // La unidad de trabajo serializa los trabajos, como la transaccion del adaptador.
  let tail = Promise.resolve();
  const serialized = {
    ...d,
    unitOfWork: {
      run: (work) => {
        const running = tail.then(() => d.unitOfWork.run(work));
        tail = running.catch(() => {});
        return running;
      },
    },
  };

  const results = await Promise.all([
    register(serialized, enteringDto),
    register(serialized, enteringDto),
  ]);

  assert.deepEqual(
    results.map((result) => result.status).sort(),
    ['alreadyRecorded', 'recorded'],
  );
  assert.equal(d.movements.size(), 1);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
});

test('a movement that fails while saving restores the stocks it already touched', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 3 }),
  ]);
  const failing = {
    ...d,
    movements: {
      ...d.movements,
      save: async () => {
        throw new Error('the history refused the movement');
      },
    },
  };

  await assert.rejects(
    register(failing, {
      ...enteringDto,
      originWarehouseId: 'WH-1',
      destinationWarehouseId: 'WH-2',
      quantity: 4,
    }),
    /the history refused the movement/,
  );

  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
  assert.equal(d.stocks.get('ART-1', 'WH-2').quantity.value, 3);
  assert.equal(d.movements.size(), 0);
});

test('an invalid movement dto is rejected before any port is asked', async () => {
  const d = {
    ...deps(),
    articles: {
      exists: async () => {
        throw new Error('the catalog must not be asked for an invalid movement');
      },
    },
  };

  await assert.rejects(
    register(d, { ...enteringDto, quantity: 0 }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementQuantityError',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});
