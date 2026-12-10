import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ApplicationError,
  Movement,
  MovementCommands,
  PaginationError,
  Stock,
  StockError,
  StockRebuild,
} from '../../dist/index.js';

const article = 'ART-1';
const otherArticle = 'ART-2';
const first = 'WH-1';
const second = 'WH-2';
const lot = 'LOT-1';

function stock(articleId, warehouseId, lotId, quantity, locationId = null) {
  return new Stock({ articleId, warehouseId, lotId, locationId, quantity });
}

function stockKey(item) {
  return JSON.stringify([
    item.articleId.value,
    item.warehouseId.value,
    item.lotId?.value ?? null,
    item.locationId?.value ?? null,
  ]);
}

/** Identidad con ubicacion: los casos con ubicaciones no pueden confundirlas con «sin ubicar». */
function describeLocatedStocks(items) {
  return items
    .map(
      (item) =>
        `${item.warehouseId.value}|${item.lotId?.value ?? 'none'}|${item.locationId?.value ?? 'none'}|${item.quantity.value}`,
    )
    .sort();
}

function describeStocks(items) {
  return items
    .map(
      (item) =>
        `${item.articleId.value}|${item.warehouseId.value}|${item.lotId?.value ?? 'none'}|${item.quantity.value}`,
    )
    .sort();
}

/** Movimiento del historial; el default es una entrada de una unidad al primer almacen. */
function movementOf(id, occurredAt, changes = {}) {
  return new Movement({
    id,
    articleId: article,
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: first,
    quantity: 1,
    occurredAt,
    ...changes,
  });
}

/** Historial de solo lectura que respeta el orden del puerto y cuenta cada pagina pedida por cursor. */
function createHistory(seed, { isTransactionOpen = () => true } = {}) {
  // El historial llega en orden de registro: eso es lo que el puerto promete.
  const ordered = [...seed];
  const reads = [];
  const outside = { count: 0 };
  const indexOf = (id) => ordered.findIndex((item) => item.id.equals(id));

  return {
    findById: async (id) => ordered[indexOf(id)] ?? null,
    list: async (query) => ordered.slice(query.offset, query.offset + query.limit),
    listAfter: async (after, limit) => {
      if (!isTransactionOpen()) {
        outside.count += 1;
      }

      reads.push({ after: after === null ? null : after.value, limit });

      if (after === null) {
        return ordered.slice(0, limit);
      }

      const cursor = indexOf(after);

      // Un cursor que no existe no puede responder una pagina vacia: cortaria la historia.
      if (cursor === -1) {
        throw new Error(`there is no movement with id ${after.value}`);
      }

      return ordered.slice(cursor + 1, cursor + 1 + limit);
    },
    findByReference: async (reference) =>
      ordered.filter((item) => item.reference === reference),
    findByArticle: async (articleId, query) =>
      ordered
        .filter((item) => item.articleId.equals(articleId))
        .slice(query.offset, query.offset + query.limit),
    reads: () => reads,
    readsOutsideTransaction: () => outside.count,
  };
}

/**
 * Doble del repositorio de existencias. `refuseWrite` frena cualquier `saveMany`: un historial
 * incoherente no puede dejar media reconstruccion escrita. `isTransactionOpen` deja ver si la
 * escritura cae adentro de la unidad de trabajo.
 */
function createStore({ refuseWrite = false, isTransactionOpen = () => true } = {}) {
  const stored = new Map();
  const calls = { findMany: 0, findByArticle: 0, saveMany: 0, replaceAll: 0 };
  const replacements = [];

  const repository = {
    findMany: async (keys) => {
      calls.findMany += 1;
      return keys.flatMap(({ articleId, warehouseId, lotId, locationId }) => {
        const found = stored.get(
          JSON.stringify([
            articleId.value,
            warehouseId.value,
            lotId?.value ?? null,
            locationId?.value ?? null,
          ]),
        );
        return found === undefined ? [] : [found];
      });
    },
    findByArticle: async (articleId, filter) => {
      calls.findByArticle += 1;
      return [...stored.values()].filter(
        (item) =>
          item.articleId.equals(articleId) &&
          (filter?.warehouseId === undefined || item.warehouseId.equals(filter.warehouseId)),
      );
    },
    findByPairs: async (pairs) =>
      [...stored.values()].filter((item) =>
        pairs.some(
          (pair) =>
            item.articleId.equals(pair.articleId) && item.warehouseId.equals(pair.warehouseId),
        ),
      ),
    existsInWarehouse: async (warehouseId) =>
      [...stored.values()].some((item) => item.warehouseId.equals(warehouseId)),
    // En memoria no hay concurrencia que frenar: el doble no bloquea nada.
    lockByPairs: async () => {},
    saveMany: async (batch) => {
      calls.saveMany += 1;
      if (refuseWrite) {
        throw new Error('an inconsistent history must not write stocks');
      }
      for (const item of batch) {
        stored.set(stockKey(item), item);
      }
    },
    replaceAll: async (batch) => {
      calls.replaceAll += 1;
      replacements.push({ open: isTransactionOpen() });
      if (refuseWrite) {
        throw new Error('an inconsistent history must not write stocks');
      }
      stored.clear();
      for (const item of batch) {
        stored.set(stockKey(item), item);
      }
    },
  };

  return {
    repository,
    calls,
    /** Existencia ya guardada, para probar que la reconstruccion no se apoya en ella. */
    seed: (items) => {
      for (const item of items) {
        stored.set(stockKey(item), item);
      }
    },
    all: () => [...stored.values()],
    /** Cada reemplazo con su instante: si la transaccion estaba abierta cuando se escribio. */
    replacements: () => replacements,
  };
}

function createUnitOfWork() {
  const work = { run: 0 };
  const requests = [];
  let open = false;

  return {
    unitOfWork: {
      run: async (task, request) => {
        work.run += 1;
        requests.push(request);
        open = true;
        try {
          return await task();
        } finally {
          open = false;
        }
      },
    },
    isOpen: () => open,
    calls: () => work,
    requests: () => requests,
  };
}

function rebuildDeps({ history, store, unitOfWork }) {
  return { movements: history, stocks: store.repository, unitOfWork };
}

function rebuild(dependencies, query) {
  return StockRebuild.run(dependencies, query);
}

test('rebuilding an empty history clears the stored stocks and reports zero movements', async () => {
  const history = createHistory([]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();
  store.seed([new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 999 })]);

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  assert.deepEqual(result, { movements: 0, stocks: [] });
  // Reconstruir es reemplazar: un historial vacio deja el guardado vacio, no lo deja como estaba.
  assert.equal(store.calls.replaceAll, 1);
  assert.equal(unitOfWork.calls().run, 1);
  assert.equal(store.all().length, 0);
  // Un historial vacio se pide igual, con el cursor nulo y la pagina del flujo: 1000, no 100.
  assert.deepEqual(history.reads(), [{ after: null, limit: 1000 }]);
});

test('rebuilding removes a stored stock the history does not produce', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 10 }),
  ]);
  const store = createStore();
  store.seed([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 999 }),
    new Stock({ articleId: 'ART-2', warehouseId: 'WH-1', quantity: 5 }),
  ]);
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  assert.equal(result.stocks.length, 1);
  assert.deepEqual(
    store.all().map((item) => [item.articleId.value, item.quantity.value]),
    [['ART-1', 10]],
  );
});

test('the history is read inside the unit of work, so the snapshot and the write are one instant', async () => {
  const unitOfWork = createUnitOfWork();
  const history = createHistory(
    [movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 10 })],
    { isTransactionOpen: unitOfWork.isOpen },
  );
  const store = createStore();

  await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }), { pageSize: 1 });

  assert.equal(history.readsOutsideTransaction(), 0);
});

test('the rebuild asks the unit of work for a consistent snapshot of the history', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 10 }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  // Pagina a pagina solo es la historia completa si todas las paginas son el mismo instante, y la
  // reescritura no se cruza con una escritura concurrente solo si la ventana es exclusiva.
  assert.deepEqual(unitOfWork.requests(), [{ isolation: 'snapshot', exclusive: true }]);
});

test('the rebuilt stocks are written inside the unit of work', async () => {
  const unitOfWork = createUnitOfWork();
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 10 }),
  ]);
  const store = createStore({ isTransactionOpen: unitOfWork.isOpen });

  await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  // Escribir despues de cerrar dejaria el historial leido y el reemplazo en instantes distintos.
  assert.deepEqual(store.replacements(), [{ open: true }]);
  assert.equal(store.calls.replaceAll, 1);
});

test('rebuilding applies an inbound, an outbound, a transfer and a lot-carrying movement in order', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 10 }),
    movementOf('MOV-2', new Date('2026-01-02T00:00:00.000Z'), {
      reason: 'sale',
      originWarehouseId: first,
      destinationWarehouseId: null,
      quantity: 4,
    }),
    movementOf('MOV-3', new Date('2026-01-03T00:00:00.000Z'), {
      reason: 'adjustment',
      originWarehouseId: first,
      destinationWarehouseId: second,
      quantity: 3,
    }),
    movementOf('MOV-4', new Date('2026-01-04T00:00:00.000Z'), {
      destinationLotId: lot,
      quantity: 6,
    }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  assert.equal(result.movements, 4);
  assert.deepEqual(describeStocks(result.stocks), [
    `${article}|${first}|${lot}|6`,
    `${article}|${first}|none|3`,
    `${article}|${second}|none|3`,
  ]);
  assert.deepEqual(describeStocks(store.all()), describeStocks(result.stocks));
  assert.equal(store.calls.replaceAll, 1);
});

test('rebuilding keeps two articles and two warehouses apart', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 5 }),
    movementOf('MOV-2', new Date('2026-01-02T00:00:00.000Z'), {
      destinationWarehouseId: second,
      quantity: 7,
    }),
    movementOf('MOV-3', new Date('2026-01-03T00:00:00.000Z'), {
      articleId: otherArticle,
      quantity: 11,
    }),
    movementOf('MOV-4', new Date('2026-01-04T00:00:00.000Z'), {
      articleId: otherArticle,
      destinationWarehouseId: second,
      quantity: 13,
    }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  assert.equal(result.stocks.length, 4);
  assert.deepEqual(describeStocks(result.stocks), [
    `${article}|${first}|none|5`,
    `${article}|${second}|none|7`,
    `${otherArticle}|${first}|none|11`,
    `${otherArticle}|${second}|none|13`,
  ]);
});

test('rebuilding replaces a drifted stock instead of adding to it', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 10 }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();
  store.seed([stock(article, first, null, 999)]);

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  assert.deepEqual(describeStocks(result.stocks), [`${article}|${first}|none|10`]);
  assert.deepEqual(describeStocks(store.all()), [`${article}|${first}|none|10`]);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 0, saveMany: 0, replaceAll: 1 });
});

test('the rebuilt stocks carry the version the history counts', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 10 }),
    movementOf('MOV-2', new Date('2026-01-02T00:00:00.000Z'), { quantity: 5 }),
    movementOf('MOV-3', new Date('2026-01-03T00:00:00.000Z'), {
      reason: 'sale',
      originWarehouseId: first,
      destinationWarehouseId: null,
      quantity: 4,
    }),
    movementOf('MOV-4', new Date('2026-01-04T00:00:00.000Z'), {
      destinationWarehouseId: second,
      quantity: 7,
    }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();
  // La version guardada no manda: la reconstruccion recalcula la suya contando el historial.
  store.seed([
    new Stock({
      articleId: article,
      warehouseId: first,
      lotId: null,
      locationId: null,
      quantity: 999,
      version: 41,
    }),
  ]);

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));
  const summary = (items) =>
    items.map((item) => `${item.warehouseId.value}|${item.quantity.value}|${item.version}`).sort();

  assert.deepEqual(summary(result.stocks), [`${first}|11|3`, `${second}|7|1`]);
  assert.deepEqual(summary(store.all()), summary(result.stocks));
});

test('rebuilding a history that drives a stock below zero fails with the movement id and writes nothing', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), { quantity: 3 }),
    movementOf('MOV-2', new Date('2026-01-02T00:00:00.000Z'), { quantity: 2 }),
    movementOf('MOV-3', new Date('2026-01-03T00:00:00.000Z'), {
      reason: 'sale',
      originWarehouseId: first,
      destinationWarehouseId: null,
      quantity: 6,
    }),
  ]);
  const store = createStore({ refuseWrite: true });
  const unitOfWork = createUnitOfWork();

  await assert.rejects(
    () =>
      rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }), { pageSize: 1 }),
    (error) =>
      error instanceof ApplicationError &&
      error.name === 'InconsistentStockHistoryError' &&
      error.movementId.value === 'MOV-3' &&
      error.cause instanceof StockError &&
      error.cause.name === 'InsufficientStockError' &&
      error.cause.message === 'insufficient stock: available 5, requested 6' &&
      error.message ===
        'the movement MOV-3 does not have the stock to cover it: insufficient stock: available 5, requested 6',
  );

  // La incoherencia aparece en la tercera pagina, despues de aplicar las dos primeras.
  assert.deepEqual(history.reads(), [
    { after: null, limit: 1 },
    { after: 'MOV-1', limit: 1 },
    { after: 'MOV-2', limit: 1 },
  ]);
  // Ni media reconstruccion ni un reemplazo viejo: el guardado queda intacto.
  assert.deepEqual(store.calls, {
    findMany: 0,
    findByArticle: 0,
    saveMany: 0,
    replaceAll: 0,
  });
  assert.deepEqual(store.replacements(), []);
  assert.deepEqual(store.all(), []);
  // El historial se lee adentro de la transaccion, asi que la transaccion se abrio y murio sin escribir.
  assert.equal(unitOfWork.calls().run, 1);
});

test('rebuilding the history reads it in pages until a page comes back short', async () => {
  const history = createHistory(
    [1, 2, 3, 4, 5].map((day) =>
      movementOf(`MOV-${day}`, new Date(`2026-01-0${day}T00:00:00.000Z`)),
    ),
  );
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }), {
    pageSize: 2,
  });

  assert.equal(result.movements, 5);
  // Cada pagina arranca despues del ultimo movimiento aplicado: el cursor es ese id, no un salto.
  assert.deepEqual(history.reads(), [
    { after: null, limit: 2 },
    { after: 'MOV-2', limit: 2 },
    { after: 'MOV-4', limit: 2 },
  ]);
  assert.deepEqual(describeStocks(result.stocks), [`${article}|${first}|none|5`]);
});

test('the rebuild streams the history in pages of a thousand, not in pages of a screen', async () => {
  // Mil quinientos movimientos: con el techo de los listados serian dieciseis viajes; con la pagina
  // del flujo son dos, y la segunda vuelve corta y termina la historia.
  const history = createHistory(
    Array.from({ length: 1500 }, (_, index) =>
      movementOf(`MOV-${String(index + 1).padStart(4, '0')}`, new Date('2026-01-01T00:00:00.000Z')),
    ),
  );
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  assert.equal(result.movements, 1500);
  assert.deepEqual(history.reads(), [
    { after: null, limit: 1000 },
    { after: 'MOV-1000', limit: 1000 },
  ]);
  assert.deepEqual(describeStocks(result.stocks), [`${article}|${first}|none|1500`]);
});

test('a page size from the caller still overrides the stream default', async () => {
  const history = createHistory(
    [1, 2, 3, 4, 5, 6, 7].map((day) =>
      movementOf(`MOV-${day}`, new Date(`2026-01-0${day}T00:00:00.000Z`)),
    ),
  );
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }), {
    pageSize: 3,
  });

  // El override explicito manda: la pagina del flujo es el default, no una imposicion.
  assert.equal(result.movements, 7);
  assert.deepEqual(history.reads(), [
    { after: null, limit: 3 },
    { after: 'MOV-3', limit: 3 },
    { after: 'MOV-6', limit: 3 },
  ]);
});

test('rebuilding with a page size that cannot be a page fails before reading the history', async () => {
  const history = createHistory([]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  await assert.rejects(
    () => rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }), { pageSize: 0 }),
    (error) =>
      error instanceof PaginationError &&
      error.name === 'InvalidPageLimitError' &&
      error.message === 'limit must be an integer between 1 and 1000',
  );

  assert.deepEqual(history.reads(), []);
  assert.equal(store.calls.replaceAll, 0);
});

test('rebuilding the history after registering the movements reproduces the stored stocks', async () => {
  const occurred = (day) => new Date(`2026-01-0${day}T00:00:00.000Z`);

  const inbound = {
    id: 'MOV-1',
    articleId: article,
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: first,
    quantity: 10,
    occurredAt: occurred(2),
  };
  const outbound = {
    id: 'MOV-2',
    articleId: article,
    reason: 'sale',
    originWarehouseId: first,
    destinationWarehouseId: null,
    quantity: 4,
    occurredAt: occurred(3),
  };
  const transfer = {
    id: 'MOV-3',
    articleId: article,
    reason: 'adjustment',
    originWarehouseId: first,
    destinationWarehouseId: second,
    quantity: 3,
    occurredAt: occurred(4),
  };
  const withLot = {
    id: 'MOV-4',
    articleId: otherArticle,
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: first,
    destinationLotId: lot,
    quantity: 6,
    occurredAt: occurred(5),
  };
  // El hecho mas viejo se registra ultimo: la reconstruccion reordena por `occurredAt`, no por alta.
  const older = {
    id: 'MOV-5',
    articleId: article,
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: first,
    quantity: 5,
    occurredAt: occurred(1),
  };

  const ledger = createLedger();
  const articles = {
    describe: async (id) => ({ exists: true, lotPolicy: id.value === otherArticle ? 'required' : 'none' }),
  };

  // La reconstruccion no depende de los minimos: este registro no declara ninguno.
  const minimums = { findMany: async () => [] };
  // Estos casos no reservan nada: el registro consulta las activas y no consume ninguna.
  const reservations = { findActiveFor: async () => [] };
  const reservationWriter = { updateStatus: async () => false };

  for (const dto of [inbound, outbound, older, transfer, withLot]) {
    await MovementCommands.register(
      {
        movements: ledger.movements,
        stocks: ledger.stocks,
        articles,
        minimums,
        reservations,
        reservationWriter,
        locations: { existsIn: async () => true },
        unitOfWork: ledger.unitOfWork,
      },
      dto,
    );
  }

  assert.deepEqual(describeStocks(ledger.all()), [
    `${article}|${first}|none|8`,
    `${article}|${second}|none|3`,
    `${otherArticle}|${first}|${lot}|6`,
  ]);

  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild({
    movements: ledger.movements,
    stocks: store.repository,
    unitOfWork: unitOfWork.unitOfWork,
  });

  assert.equal(result.movements, 5);
  assert.deepEqual(describeStocks(result.stocks), [
    `${article}|${first}|none|8`,
    `${article}|${second}|none|3`,
    `${otherArticle}|${first}|${lot}|6`,
  ]);
  assert.deepEqual(describeStocks(result.stocks), describeStocks(ledger.all()));
  assert.deepEqual(describeStocks(store.all()), describeStocks(ledger.all()));
});

/** Un libro en memoria con historial, existencias y la transaccion que los contiene. */
function createLedger() {
  const movements = new Map();
  const stocks = new Map();

  const movementStore = {
    insert: async (item) => {
      const stored = movements.get(item.id.value);
      if (stored !== undefined) {
        return { status: 'alreadyRecorded', movement: stored };
      }

      movements.set(item.id.value, item);
      return { status: 'inserted' };
    },
    findById: async (id) => movements.get(id.value) ?? null,
    list: async (query) =>
      [...movements.values()].slice(query.offset, query.offset + query.limit),
    listAfter: async (after, limit) => {
      const all = [...movements.values()];
      const from = after === null ? 0 : all.findIndex((item) => item.id.equals(after)) + 1;

      return all.slice(from, from + limit);
    },
    findByReference: async (reference) =>
      [...movements.values()].filter((item) => item.reference === reference),
    findByArticle: async (articleId, query) =>
      [...movements.values()]
        .filter((item) => item.articleId.equals(articleId))
        .slice(query.offset, query.offset + query.limit),
  };

  const stockStore = {
    findMany: async (keys) =>
      keys.flatMap(({ articleId, warehouseId, lotId, locationId }) => {
        const found = stocks.get(
          JSON.stringify([
            articleId.value,
            warehouseId.value,
            lotId?.value ?? null,
            locationId?.value ?? null,
          ]),
        );
        return found === undefined ? [] : [found];
      }),
    findByArticle: async (articleId, filter) =>
      [...stocks.values()].filter(
        (item) =>
          item.articleId.equals(articleId) &&
          (filter?.warehouseId === undefined || item.warehouseId.equals(filter.warehouseId)),
      ),
    findByPairs: async (pairs) =>
      [...stocks.values()].filter((item) =>
        pairs.some(
          (pair) =>
            item.articleId.equals(pair.articleId) && item.warehouseId.equals(pair.warehouseId),
        ),
      ),
    existsInWarehouse: async (warehouseId) =>
      [...stocks.values()].some((item) => item.warehouseId.equals(warehouseId)),
    // En memoria no hay concurrencia que frenar: el doble no bloquea nada.
    lockByPairs: async () => {},
    saveMany: async (batch) => {
      for (const item of batch) {
        stocks.set(stockKey(item), item);
      }
    },
  };

  return {
    movements: movementStore,
    stocks: stockStore,
    unitOfWork: { run: async (task) => task() },
    all: () => [...stocks.values()],
  };
}

test('the replay follows the recording order, so a tie on the business date cannot invert the balance', async () => {
  const at = new Date('2026-05-01T09:00:00.000Z');
  // Misma fecha del negocio: primero se registra la compra, despues la venta. El id de la venta
  // ordena antes alfabeticamente, asi que ordenar por fecha + id invertiria la historia.
  const history = createHistory([
    movementOf('ZPURCHASE', at, { quantity: 10 }),
    movementOf('ASALE', at, { reason: 'sale', originWarehouseId: first, destinationWarehouseId: null, quantity: 4 }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  assert.equal(result.movements, 2);
  assert.equal(store.all().length, 1);
  assert.equal(store.all()[0].quantity.value, 6);
});

test('rebuilding keeps two locations of the same pair apart', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), {
      quantity: 10,
      destinationLocationId: 'LOC-1',
    }),
    movementOf('MOV-2', new Date('2026-01-02T00:00:00.000Z'), {
      quantity: 4,
      destinationLocationId: 'LOC-2',
    }),
    movementOf('MOV-3', new Date('2026-01-03T00:00:00.000Z'), {
      reason: 'adjustment',
      originWarehouseId: first,
      originLocationId: 'LOC-1',
      destinationWarehouseId: first,
      destinationLocationId: 'LOC-2',
      quantity: 6,
    }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild(rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }));

  // Dos ubicaciones del mismo par son dos existencias: la identidad incluye la ubicacion.
  assert.equal(result.stocks.length, 2);
  assert.deepEqual(describeLocatedStocks(result.stocks), [
    `${first}|none|LOC-1|4`,
    `${first}|none|LOC-2|10`,
  ]);
  assert.deepEqual(describeLocatedStocks(store.all()), describeLocatedStocks(result.stocks));
});

test('the rebuild never asks for the locations: the history already carries them', async () => {
  const history = createHistory([
    movementOf('MOV-1', new Date('2026-01-01T00:00:00.000Z'), {
      quantity: 10,
      destinationLocationId: 'LOC-1',
    }),
  ]);
  const store = createStore();
  const unitOfWork = createUnitOfWork();
  const asked = [];
  const locations = {
    existsIn: async (warehouseId, locationId) => {
      asked.push(`${warehouseId.value}|${locationId.value}`);
      return true;
    },
  };

  const result = await rebuild({
    ...rebuildDeps({ history, store, unitOfWork: unitOfWork.unitOfWork }),
    locations,
  });

  assert.deepEqual(asked, []);
  assert.deepEqual(describeLocatedStocks(result.stocks), [`${first}|none|LOC-1|10`]);
});

test('rebuilding after registering located movements reproduces the stored stocks', async () => {
  const occurred = (day) => new Date(`2026-01-0${day}T00:00:00.000Z`);
  const inbound = {
    id: 'MOV-1',
    articleId: article,
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: first,
    destinationLocationId: 'LOC-1',
    quantity: 10,
    occurredAt: occurred(2),
  };
  const moved = {
    id: 'MOV-2',
    articleId: article,
    reason: 'adjustment',
    originWarehouseId: first,
    originLocationId: 'LOC-1',
    destinationWarehouseId: first,
    destinationLocationId: 'LOC-2',
    quantity: 4,
    occurredAt: occurred(3),
  };

  const ledger = createLedger();
  const articles = { describe: async () => ({ exists: true, lotPolicy: 'none' }) };
  const minimums = { findMany: async () => [] };
  const reservations = { findActiveFor: async () => [] };
  const reservationWriter = { updateStatus: async () => false };
  const locations = { existsIn: async () => true };

  for (const dto of [inbound, moved]) {
    await MovementCommands.register(
      {
        movements: ledger.movements,
        stocks: ledger.stocks,
        articles,
        minimums,
        reservations,
        reservationWriter,
        locations,
        unitOfWork: ledger.unitOfWork,
      },
      dto,
    );
  }

  assert.deepEqual(describeLocatedStocks(ledger.all()), [
    `${first}|none|LOC-1|6`,
    `${first}|none|LOC-2|4`,
  ]);

  const store = createStore();
  const unitOfWork = createUnitOfWork();

  const result = await rebuild({
    movements: ledger.movements,
    stocks: store.repository,
    unitOfWork: unitOfWork.unitOfWork,
  });

  assert.equal(result.movements, 2);
  assert.deepEqual(describeLocatedStocks(result.stocks), describeLocatedStocks(ledger.all()));
  assert.deepEqual(describeLocatedStocks(store.all()), describeLocatedStocks(ledger.all()));
});
