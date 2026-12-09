import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  ArticleIdError,
  InsufficientAvailableStockError,
  Movement,
  MovementCommands,
  MovementError,
  MovementQueries,
  Quantity,
  Reservation,
  Stock,
  StockError,
  StockMinimum,
  WarehouseId,
} from '../../dist/index.js';

const occurredAt = new Date('2026-01-15T10:00:00.000Z');

const enteringDto = {
  id: 'MOV-1',
  articleId: 'ART-1',
  originWarehouseId: null,
  destinationWarehouseId: ' WH-1 ',
  quantity: 10,
  occurredAt,
  reason: 'purchase',
};

/** Doble del catalogo: una sola consulta dice si el articulo existe y si se sigue por lote. */
function createCatalog(known = ['ART-1'], lotPolicy = 'none') {
  const ids = new Set(known);
  return {
    describe: async (id) => ({ exists: ids.has(id.value), lotPolicy }),
  };
}

/**
 * Doble de las existencias y del historial, mas la unidad de trabajo que las contiene. Las escrituras
 * y el `insert` fallan fuera de `run`, y la unidad de trabajo restaura el estado previo si el trabajo
 * falla, como la transaccion del adaptador.
 */
function createLedger(initial = []) {
  const key = (articleId, warehouseId, lotId = null, locationId = null) =>
    JSON.stringify([articleId, warehouseId, lotId, locationId]);
  const transaction = { depth: 0 };
  let stocks = new Map(
    initial.map((stock) => [
      key(
        stock.articleId.value,
        stock.warehouseId.value,
        stock.lotId?.value ?? null,
        stock.locationId?.value ?? null,
      ),
      stock,
    ]),
  );
  let movements = new Map();
  let calls = { insert: 0, findById: 0 };
  let stockCalls = { findMany: 0, findByArticle: 0, findByPairs: 0, saveMany: 0 };
  let readPairs = [];
  let asked = null;
  let articleAsked = null;
  let referenceAsked = null;

  const stockStore = {
    findMany: async (keys) => {
      assert.ok(transaction.depth > 0, 'a stock is only read inside the unit of work');
      stockCalls.findMany += 1;
      return keys.flatMap(({ articleId, warehouseId, lotId, locationId }) => {
        const found = stocks.get(
          key(articleId.value, warehouseId.value, lotId?.value ?? null, locationId?.value ?? null),
        );
        return found === undefined ? [] : [found];
      });
    },
    findByArticle: async (articleId, filter) => {
      stockCalls.findByArticle += 1;
      return [...stocks.values()].filter(
        (stock) =>
          stock.articleId.value === articleId.value &&
          (filter?.warehouseId === undefined ||
            stock.warehouseId.value === filter.warehouseId.value),
      );
    },
    findByPairs: async (pairs) => {
      assert.ok(transaction.depth > 0, 'a stock is only read inside the unit of work');
      stockCalls.findByPairs += 1;
      readPairs = pairs;
      return [...stocks.values()].filter((stock) =>
        pairs.some(
          (pair) =>
            stock.articleId.value === pair.articleId.value &&
            stock.warehouseId.value === pair.warehouseId.value,
        ),
      );
    },
    // El registro no pregunta por el almacen entero: el doble lo ofrece porque el puerto lo exige.
    existsInWarehouse: async (warehouseId) =>
      [...stocks.values()].some((stock) => stock.warehouseId.value === warehouseId.value),
    // En memoria no hay otra conexion que frenar, pero el bloqueo es parte del registro y va adentro
    // de la transaccion como la lectura y la escritura que protege.
    lockByPairs: async () => {
      assert.ok(transaction.depth > 0, 'a stock is only locked inside the unit of work');
    },
    saveMany: async (batch) => {
      assert.ok(transaction.depth > 0, 'a stock is only written inside the unit of work');
      stockCalls.saveMany += 1;
      for (const stock of batch) {
        stocks.set(
          key(
            stock.articleId.value,
            stock.warehouseId.value,
            stock.lotId?.value ?? null,
            stock.locationId?.value ?? null,
          ),
          stock,
        );
      }
    },
    get: (articleId, warehouseId, lotId = null, locationId = null) =>
      stocks.get(key(articleId, warehouseId, lotId, locationId)) ?? null,
    size: () => stocks.size,
    calls: () => stockCalls,
    pairsAsked: () => readPairs,
    snapshot: () => new Map(stocks),
    restore: (snapshot) => {
      stocks = new Map(snapshot);
    },
  };

  const movementStore = {
    insert: async (movement) => {
      assert.ok(transaction.depth > 0, 'a movement is only written inside the unit of work');
      calls.insert += 1;
      const existing = movements.get(movement.id.value);
      if (existing !== undefined) {
        return { status: 'alreadyRecorded', movement: existing };
      }
      movements.set(movement.id.value, movement);
      return { status: 'inserted' };
    },
    findById: async (id) => {
      calls.findById += 1;
      return movements.get(id.value) ?? null;
    },
    list: async (query) => {
      asked = query;
      return [...movements.values()].slice(query.offset, query.offset + query.limit);
    },
    findByReference: async (reference) => {
      referenceAsked = reference;
      return [...movements.values()].filter((movement) => movement.reference === reference);
    },
    findByArticle: async (articleId, query) => {
      articleAsked = query;
      return [...movements.values()]
        .filter((movement) => movement.articleId.equals(articleId))
        .slice(query.offset, query.offset + query.limit);
    },
    get: (id) => movements.get(id),
    size: () => movements.size,
    snapshot: () => new Map(movements),
    restore: (snapshot) => {
      movements = new Map(snapshot);
    },
    calls: () => calls,
    asked: () => asked,
    articleAsked: () => articleAsked,
    referenceAsked: () => referenceAsked,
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
    depth: () => transaction.depth,
  };

  return { stocks: stockStore, movements: movementStore, unitOfWork };
}

/**
 * Doble de los minimos, partido como el puerto. Cuenta las lecturas y guarda la ultima peticion:
 * el registro tiene que preguntar una sola vez por todos los pares que toca.
 */
function createMinimums(initial = []) {
  const pair = (articleId, warehouseId) => JSON.stringify([articleId, warehouseId]);
  const stored = new Map(
    initial.map((item) => [pair(item.articleId.value, item.warehouseId.value), item]),
  );
  let reads = 0;
  let asked = [];

  return {
    findMany: async (keys) => {
      reads += 1;
      asked = keys;
      return keys.flatMap(({ articleId, warehouseId }) => {
        const found = stored.get(pair(articleId.value, warehouseId.value));
        return found === undefined ? [] : [found];
      });
    },
    reads: () => reads,
    asked: () => asked,
  };
}

/**
 * Doble del lector y del escritor de reservas: comparten el guardado, asi lo que consume el
 * movimiento lo ve despues la lectura. Cuenta las lecturas y las escrituras por separado, porque el
 * registro tiene que preguntar una sola vez por todos los pares que toca y escribir una sola vez.
 */
function createReservations(initial = []) {
  const reservations = new Map(initial.map((reservation) => [reservation.id.value, reservation]));
  const calls = { findById: 0, findActiveFor: 0, findByReference: 0 };
  const writes = { insert: 0, updateStatus: 0 };
  let asked = [];

  const reader = {
    findById: async (id) => {
      calls.findById += 1;
      return reservations.get(id.value) ?? null;
    },
    findActiveFor: async (pairs) => {
      calls.findActiveFor += 1;
      asked = pairs;
      return [...reservations.values()].filter(
        (reservation) =>
          reservation.status === 'active' &&
          pairs.some(
            (pair) =>
              reservation.articleId.value === pair.articleId.value &&
              reservation.warehouseId.value === pair.warehouseId.value,
          ),
      );
    },
    findByReference: async (reference) => {
      calls.findByReference += 1;
      return [...reservations.values()].filter(
        (reservation) => reservation.reference === reference,
      );
    },
  };

  const writer = {
    insert: async (reservation) => {
      writes.insert += 1;
      const stored = reservations.get(reservation.id.value);

      if (stored !== undefined) {
        return { status: 'idTaken', reservation: stored };
      }

      reservations.set(reservation.id.value, reservation);
      return { status: 'inserted' };
    },
    updateStatus: async (id, status) => {
      writes.updateStatus += 1;
      const stored = reservations.get(id.value);

      if (stored === undefined) {
        return false;
      }

      reservations.set(id.value, stored.withStatus(status));
      return true;
    },
  };

  return {
    ...reader,
    writer,
    calls: () => calls,
    writes: () => writes,
    asked: () => asked,
    get: (id) => reservations.get(id) ?? null,
    active: () =>
      [...reservations.values()].filter((reservation) => reservation.status === 'active'),
  };
}

/**
 * Doble del directorio de ubicaciones: guarda los pares almacen + ubicacion que conoce, asi una
 * ubicacion de otro almacen es una que no esta. Registra cada consulta para poder contar viajes.
 */
function createLocations(known = ['WH-1|LOC-1', 'WH-1|LOC-2', 'WH-2|LOC-3']) {
  const places = new Set(known);
  const asked = [];

  return {
    existsIn: async (warehouseId, locationId) => {
      asked.push(`${warehouseId.value}|${locationId.value}`);
      return places.has(`${warehouseId.value}|${locationId.value}`);
    },
    asked: () => asked,
  };
}

function minimum(articleId, warehouseId, value) {
  return new StockMinimum({ articleId, warehouseId, minimum: value });
}

/**
 * Reserva del par, activa salvo que se pida otro estado: el aviso mira la cantidad comprometida del
 * par, de cualquier referencia.
 */
function reservationOf(id, quantity, status = 'active', pair = {}) {
  const reservation = new Reservation({
    id,
    articleId: pair.articleId ?? 'ART-1',
    warehouseId: pair.warehouseId ?? 'WH-1',
    lotId: null,
    locationId: null,
    quantity,
    reference: `REF-${id}`,
    expiresAt: null,
  });

  return status === 'active' ? reservation : reservation.withStatus(status);
}

function deps(
  initialStocks = [],
  knownArticles = ['ART-1'],
  lotPolicy = 'none',
  initialMinimums = [],
  knownLocations = undefined,
  initialReservations = [],
) {
  const ledger = createLedger(initialStocks);
  return {
    ...ledger,
    articles: createCatalog(knownArticles, lotPolicy),
    minimums: createMinimums(initialMinimums),
    reservations: createReservations(initialReservations),
    locations: createLocations(knownLocations),
  };
}

function register(d, dto) {
  return MovementCommands.register(
    {
      movements: d.movements,
      stocks: d.stocks,
      articles: d.articles,
      minimums: d.minimums,
      reservations: d.reservations,
      reservationWriter: d.reservations.writer,
      locations: d.locations,
      unitOfWork: d.unitOfWork,
    },
    dto,
  );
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
  const d = deps([new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })]);

  const result = await register(d, {
    ...enteringDto,
    reason: 'sale',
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
    reason: 'adjustment',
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

test('a transfer reads the stocks once and writes them once', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 3 }),
  ]);

  await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
    quantity: 4,
  });

  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 1,
    saveMany: 1,
  });
});

test('a movement without enough stock is rejected and stores nothing', async () => {
  const d = deps([new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 3 })]);

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: 'sale',
      originWarehouseId: 'WH-1',
      destinationWarehouseId: null,
      quantity: 5,
    }),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.name === 'InsufficientAvailableStockError' &&
      error.available === 3 &&
      error.requested === 5,
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 3);
  assert.equal(d.stocks.calls().saveMany, 0);
});

test('an inbound movement with a lot creates the stock of that lot, not the one without lot', async () => {
  const d = deps([new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 4 })], undefined, 'required');

  const result = await register(d, { ...enteringDto, destinationLotId: ' LOT-1 ' });

  assert.equal(result.status, 'recorded');
  assert.equal(result.stocks[0].lotId.value, 'LOT-1');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 4);
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-1').quantity.value, 10);
  assert.equal(d.stocks.size(), 2);
});

test('an article tracked by lot rejects a movement that does not declare one', async () => {
  const d = deps([], undefined, 'required');

  await assert.rejects(
    register(d, enteringDto),
    (error) =>
      error instanceof MovementError &&
      error.name === 'MovementLotRequiredError' &&
      error.message === 'the article requires a lot on every effect of the movement',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test('an article tracked by lot accepts the movement that declares it', async () => {
  const d = deps([], undefined, 'required');

  const result = await register(d, { ...enteringDto, destinationLotId: 'LOT-1' });

  assert.equal(result.status, 'recorded');
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-1').quantity.value, 10);
});

test('an article not tracked by lot rejects a movement that declares one', async () => {
  const d = deps([], undefined, 'none');

  await assert.rejects(
    register(d, { ...enteringDto, destinationLotId: 'LOT-1' }),
    (error) =>
      error instanceof MovementError &&
      error.name === 'MovementLotNotAllowedError' &&
      error.message === 'the article does not accept lots, so the movement cannot declare one',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test('the catalog is asked once per registration, with the transaction closed', async () => {
  const d = deps();
  const asked = [];
  const articles = {
    describe: async (id) => {
      assert.equal(d.unitOfWork.depth(), 0, 'the catalog is asked with the transaction closed');
      asked.push(id.value);
      return { exists: true, lotPolicy: 'none' };
    },
  };

  await register({ ...d, articles }, enteringDto);

  assert.deepEqual(asked, ['ART-1']);
});

test('an outbound movement with a lot decreases only that lot', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-1', quantity: 7 }),
    ],
    undefined,
    'required',
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-1').quantity.value, 3);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
});

test('a lot without enough stock is rejected even when another lot has stock', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 100 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-1', quantity: 3 }),
    ],
    undefined,
    'required',
  );

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: 'sale',
      originWarehouseId: 'WH-1',
      originLotId: 'LOT-1',
      destinationWarehouseId: null,
      quantity: 5,
    }),
    (error) =>
      error instanceof StockError &&
      error.name === 'InsufficientStockError' &&
      error.message === 'insufficient stock: available 3, requested 5',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-1').quantity.value, 3);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 100);
});

test('a transfer with lots reads once and writes once', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-2', quantity: 20 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', lotId: 'LOT-2', quantity: 3 }),
    ],
    undefined,
    'required',
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: 'WH-2',
    destinationLotId: 'LOT-2',
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 1,
    saveMany: 1,
  });
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-1').quantity.value, 6);
  assert.equal(d.stocks.get('ART-1', 'WH-2', 'LOT-2').quantity.value, 7);
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-2').quantity.value, 20);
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

test('registering a movement writes it once and never reads the history', async () => {
  const d = deps();

  await register(d, enteringDto);

  assert.deepEqual(d.movements.calls(), { insert: 1, findById: 0 });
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

test('a replay still needs the catalog to know the article', async () => {
  const d = deps();
  await register(d, enteringDto);

  await assert.rejects(
    register({ ...d, articles: createCatalog([]) }, enteringDto),
    (error) =>
      error instanceof MovementError && error.name === 'UnknownMovementArticleError',
  );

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
      insert: async () => {
        throw new Error('the history refused the movement');
      },
    },
  };

  await assert.rejects(
    register(failing, {
      ...enteringDto,
      reason: 'adjustment',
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
      describe: async () => {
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

test('reading a movement returns it, and an unknown id returns null', async () => {
  const d = deps();
  await register(d, enteringDto);

  const found = await MovementQueries.get(d.movements, 'MOV-1');
  const missing = await MovementQueries.get(d.movements, 'MOV-9');

  assert.ok(found instanceof Movement);
  assert.equal(found.kind, 'inbound');
  assert.equal(missing, null);
});

test('listing movements returns a page and reports whether more remain', async () => {
  const d = deps();
  await register(d, enteringDto);
  await register(d, { ...enteringDto, id: 'MOV-2' });
  await register(d, { ...enteringDto, id: 'MOV-3' });

  const first = await MovementQueries.list(d.movements, { limit: 2, offset: 0 });

  assert.deepEqual(
    first.items.map((movement) => movement.id.value),
    ['MOV-1', 'MOV-2'],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(d.movements.asked(), { limit: 3, offset: 0 });

  const second = await MovementQueries.list(d.movements, { limit: 2, offset: 2 });

  assert.deepEqual(
    second.items.map((movement) => movement.id.value),
    ['MOV-3'],
  );
  assert.equal(second.hasMore, false);
});

/** Lector que falla si lo tocan: la entrada se valida antes de pedirle algo al puerto. */
function createForbiddenReader() {
  const refuse = () => {
    throw new Error('the reader must not be asked with invalid input');
  };

  return { findById: refuse, list: refuse, findByReference: refuse, findByArticle: refuse };
}

test('querying movements by reference returns every reason of that reference and nothing else', async () => {
  const d = deps();
  await register(d, { ...enteringDto, id: 'MOV-1', reference: ' SALE-9 ' });
  await register(d, { ...enteringDto, id: 'MOV-2', reason: 'return', reference: 'SALE-9' });
  await register(d, { ...enteringDto, id: 'MOV-3', reference: 'OTHER-1' });

  const found = await MovementQueries.byReference(d.movements, '  SALE-9  ');

  assert.deepEqual(
    found.map((movement) => movement.id.value).sort(),
    ['MOV-1', 'MOV-2'],
  );
  // La referencia se recorta antes del puerto: buscar con espacios es buscar la misma.
  assert.equal(d.movements.referenceAsked(), 'SALE-9');
});

test('querying movements by an unknown reference returns an empty list', async () => {
  const d = deps();
  await register(d, { ...enteringDto, reference: 'SALE-9' });

  const found = await MovementQueries.byReference(d.movements, 'NOPE-1');

  assert.deepEqual(found, []);
  assert.equal(d.movements.referenceAsked(), 'NOPE-1');
});

test('querying movements by a blank reference fails before the port', async () => {
  await assert.rejects(
    () => MovementQueries.byReference(createForbiddenReader(), '   '),
    (error) =>
      error instanceof MovementError &&
      error.name === 'InvalidMovementReferenceError' &&
      error.message === 'movement reference must be a non-empty string or null',
  );
});

test('querying movements by article returns a page with the limit + 1 probe', async () => {
  const d = deps([], ['ART-1', 'ART-2']);
  await register(d, { ...enteringDto, id: 'MOV-1' });
  await register(d, { ...enteringDto, id: 'MOV-2' });
  await register(d, { ...enteringDto, id: 'MOV-3' });
  await register(d, { ...enteringDto, id: 'MOV-4', articleId: 'ART-2' });

  const first = await MovementQueries.byArticle(d.movements, ' ART-1 ', { limit: 2, offset: 0 });

  assert.deepEqual(
    first.items.map((movement) => movement.id.value),
    ['MOV-1', 'MOV-2'],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(d.movements.articleAsked(), { limit: 3, offset: 0 });
  assert.ok(first.items.every((movement) => movement.articleId.value === 'ART-1'));

  const second = await MovementQueries.byArticle(d.movements, 'ART-1', { limit: 2, offset: 2 });

  assert.deepEqual(
    second.items.map((movement) => movement.id.value),
    ['MOV-3'],
  );
  assert.equal(second.hasMore, false);
});

test('querying movements by article with an invalid id fails before the port', async () => {
  await assert.rejects(
    () => MovementQueries.byArticle(createForbiddenReader(), '  ', { limit: 2, offset: 0 }),
    (error) =>
      error instanceof ArticleIdError &&
      error.name === 'InvalidArticleIdError' &&
      error.message === 'article id must be a non-empty string',
  );
});

test('a transfer between two lots of one warehouse moves only those stocks', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-2', quantity: 3 }),
    ],
    undefined,
    'required',
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: 'WH-1',
    destinationLotId: 'LOT-2',
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(result.movement.kind, 'transfer');
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 1,
    saveMany: 1,
  });
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-1').quantity.value, 6);
  assert.equal(d.stocks.get('ART-1', 'WH-1', 'LOT-2').quantity.value, 7);
});

test('a movement that takes the total below the minimum returns the alert', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 8)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(result.alerts.length, 1);
  const [alert] = result.alerts;
  assert.ok(alert.articleId instanceof ArticleId);
  assert.ok(alert.warehouseId instanceof WarehouseId);
  assert.ok(alert.available instanceof Quantity);
  assert.ok(alert.minimum instanceof Quantity);
  assert.equal(alert.articleId.value, 'ART-1');
  assert.equal(alert.warehouseId.value, 'WH-1');
  assert.equal(alert.available.value, 6);
  assert.equal(alert.minimum.value, 8);
});

test('a movement that leaves the total exactly at the minimum does not alert', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 8)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    quantity: 2,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(result.stocks[0].quantity.value, 8);
  assert.deepEqual(result.alerts, []);
});

test('a minimum of null never alerts', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', null)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    quantity: 9,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(result.stocks[0].quantity.value, 1);
  assert.deepEqual(result.alerts, []);
});

test('the alert compares the sum of the lots of the warehouse', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-2', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-3', quantity: 10 }),
    ],
    undefined,
    'required',
    [minimum('ART-1', 'WH-1', 20)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: null,
    quantity: 6,
  });

  assert.equal(result.status, 'recorded');
  // El lote que salio queda por debajo del minimo, pero la suma del par (4 + 10 + 10) lo alcanza.
  assert.equal(result.stocks[0].quantity.value, 4);
  assert.deepEqual(result.alerts, []);
});

test('a replay carries no alerts and does not ask the minimums again', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 8)],
  );
  const saleDto = {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    quantity: 4,
  };

  const first = await register(d, saleDto);
  const second = await register(d, saleDto);

  assert.equal(first.alerts.length, 1);
  assert.equal(second.status, 'alreadyRecorded');
  assert.equal('alerts' in second, false);
  assert.equal(d.minimums.reads(), 1);
});

test('an alert fires when the physical total is above the minimum but the available is below it', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 10)],
    undefined,
    [reservationOf('RES-1', 9)],
  );

  const result = await register(d, { ...enteringDto, quantity: 2 });

  assert.equal(result.status, 'recorded');
  // La fisica queda en 12, por encima del minimo: el aviso sale de lo disponible, no del total.
  assert.equal(result.stocks[0].quantity.value, 12);
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].available.value, 3);
  assert.equal(result.alerts[0].minimum.value, 10);
});

test('no alert when the available is at or above the minimum', async () => {
  for (const reserved of [2, 1]) {
    const d = deps(
      [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
      undefined,
      'none',
      [minimum('ART-1', 'WH-1', 10)],
      undefined,
      [reservationOf('RES-1', reserved)],
    );

    const result = await register(d, { ...enteringDto, quantity: 2 });

    assert.equal(result.status, 'recorded');
    // 12 fisicos menos lo reservado: justo en el minimo (10) y por encima (11) no avisan.
    assert.equal(result.stocks[0].quantity.value, 12);
    assert.deepEqual(result.alerts, []);
  }
});

test('the reservations are asked once per registration, also for the alert', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 3 }),
    ],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 8), minimum('ART-1', 'WH-2', 20)],
    undefined,
    [reservationOf('RES-1', 4, 'active', { warehouseId: 'WH-2' })],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  // Una sola lectura para las dos cosas: la disponible de la salida y el aviso del minimo.
  assert.deepEqual(d.reservations.calls(), { findById: 0, findActiveFor: 1, findByReference: 0 });
  assert.deepEqual(
    d.reservations
      .asked()
      .map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`)
      .sort(),
    ['ART-1|WH-1', 'ART-1|WH-2'],
  );
  // WH-1 queda en 6 fisicos y WH-2 en 7 con 4 reservados: 3 disponibles contra un minimo de 20.
  assert.deepEqual(
    result.alerts.map((alert) => `${alert.warehouseId.value}|${alert.available.value}`),
    ['WH-1|6', 'WH-2|3'],
  );
});

test('a registration with a minimum and a consumed reservation alerts with the derived available', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 5)],
    undefined,
    [reservationOf('RES-A', 4), reservationOf('RES-B', 3)],
  );

  // La salida consume RES-A: despues de escribir quedan 6 fisicos y solo RES-B comprometida.
  const result = await register(d, saleDto({ reference: 'REF-RES-A' }));

  assert.equal(result.status, 'recorded');
  assert.equal(d.reservations.get('RES-A').status, 'consumed');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 6);
  // La consumida deja de contar y las demas siguen: 6 menos 3, el mismo nivel que daba la segunda
  // lectura, sin pedirla.
  assert.deepEqual(
    result.alerts.map((alert) => `${alert.warehouseId.value}|${alert.available.value}`),
    ['WH-1|3'],
  );
  assert.deepEqual(d.reservations.calls(), { findById: 0, findActiveFor: 1, findByReference: 0 });
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 1 });
});

test('a movement whose pairs have no minimum does not read again for the alert', async () => {
  const d = deps();

  await register(d, enteringDto);

  // El registro lee los pares una vez para las existencias; una entrada no consulta reservas, y el
  // aviso sin minimo no lee nada.
  assert.equal(d.minimums.reads(), 1);
  assert.equal(d.stocks.calls().findByPairs, 1);
  assert.equal(d.reservations.calls().findActiveFor, 0);
});

test('the minimums are asked once per registration with every affected pair', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 3 }),
    ],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 8)],
  );

  await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
    quantity: 4,
  });

  assert.equal(d.minimums.reads(), 1);
  assert.deepEqual(
    d.minimums.asked().map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`).sort(),
    ['ART-1|WH-1', 'ART-1|WH-2'],
  );
});

test('a movement that touches two pairs reads the stock of both in one call', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 3 }),
    ],
    undefined,
    'none',
    [minimum('ART-1', 'WH-1', 8), minimum('ART-1', 'WH-2', 20)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  // Los dos pares se leen juntos —una vez para el efecto y otra para el aviso—: antes eran dos
  // `findByArticle`, uno por par con minimo.
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
  assert.deepEqual(
    d.stocks
      .pairsAsked()
      .map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`)
      .sort(),
    ['ART-1|WH-1', 'ART-1|WH-2'],
  );
  // Los dos totales salen de esa lectura: 6 de WH-1 y 7 de WH-2, los dos por debajo de su minimo.
  assert.deepEqual(
    result.alerts.map((alert) => `${alert.warehouseId.value}|${alert.available.value}`),
    ['WH-1|6', 'WH-2|7'],
  );
});

test('a transfer between two lots of one warehouse asks that pair once and alerts once', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', lotId: 'LOT-2', quantity: 3 }),
    ],
    undefined,
    'required',
    [minimum('ART-1', 'WH-1', 20)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: 'WH-1',
    destinationLotId: 'LOT-2',
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(d.minimums.asked().length, 1);
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].available.value, 13);
  assert.equal(result.alerts[0].minimum.value, 20);
});

test('an inbound movement with a location creates the stock of that location, not the one without location', async () => {
  const d = deps([new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 4 })]);

  const result = await register(d, { ...enteringDto, destinationLocationId: ' LOC-1 ' });

  assert.equal(result.status, 'recorded');
  assert.equal(result.stocks[0].locationId.value, 'LOC-1');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 4);
  assert.equal(d.stocks.get('ART-1', 'WH-1', null, 'LOC-1').quantity.value, 10);
  assert.equal(d.stocks.size(), 2);
});

test('an outbound movement with a location decreases only that location', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', locationId: 'LOC-1', quantity: 7 }),
  ]);

  const result = await register(d, {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    originLocationId: 'LOC-1',
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(d.stocks.get('ART-1', 'WH-1', null, 'LOC-1').quantity.value, 3);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
});

test('a location without enough stock is rejected even when another location has stock', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 100 }),
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', locationId: 'LOC-1', quantity: 3 }),
  ]);

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: 'sale',
      originWarehouseId: 'WH-1',
      originLocationId: 'LOC-1',
      destinationWarehouseId: null,
      quantity: 5,
    }),
    (error) =>
      error instanceof StockError &&
      error.name === 'InsufficientStockError' &&
      error.message === 'insufficient stock: available 3, requested 5',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get('ART-1', 'WH-1', null, 'LOC-1').quantity.value, 3);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 100);
});

test('a transfer between two locations of one warehouse reads once and writes once', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', locationId: 'LOC-1', quantity: 10 }),
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', locationId: 'LOC-2', quantity: 3 }),
  ]);

  const result = await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLocationId: 'LOC-1',
    destinationWarehouseId: 'WH-1',
    destinationLocationId: 'LOC-2',
    quantity: 4,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(result.movement.kind, 'transfer');
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 1,
    saveMany: 1,
  });
  assert.equal(d.stocks.get('ART-1', 'WH-1', null, 'LOC-1').quantity.value, 6);
  assert.equal(d.stocks.get('ART-1', 'WH-1', null, 'LOC-2').quantity.value, 7);
});

test('a location of another warehouse is rejected before the transaction', async () => {
  const d = deps([], undefined, 'none', [], ['WH-1|LOC-1']);

  await assert.rejects(
    register(d, { ...enteringDto, destinationWarehouseId: 'WH-2', destinationLocationId: 'LOC-1' }),
    (error) =>
      error instanceof MovementError &&
      error.name === 'MovementLocationNotInWarehouseError' &&
      error.message === 'the movement location LOC-1 does not belong to warehouse WH-2',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
  assert.equal(d.unitOfWork.depth(), 0);
});

test('an unknown location is rejected before the transaction and never touches the stock', async () => {
  const d = deps([], undefined, 'none', [], []);
  const refuse = () => {
    throw new Error('the stock must not be touched for an unknown location');
  };
  const untouched = {
    ...d,
    stocks: {
      ...d.stocks,
      findMany: refuse,
      findByArticle: refuse,
      findByPairs: refuse,
      saveMany: refuse,
    },
  };

  await assert.rejects(
    register(untouched, { ...enteringDto, destinationLocationId: 'LOC-9' }),
    (error) =>
      error instanceof MovementError &&
      error.name === 'MovementLocationNotInWarehouseError' &&
      error.message === 'the movement location LOC-9 does not belong to warehouse WH-1',
  );

  assert.equal(d.movements.size(), 0);
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 0,
    saveMany: 0,
  });
  assert.equal(d.stocks.size(), 0);
});

test('the location directory is asked once per declared location, with the transaction closed', async () => {
  const d = deps([
    new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', locationId: 'LOC-1', quantity: 20 }),
  ]);
  const asked = [];
  const locations = {
    existsIn: async (warehouseId, locationId) => {
      assert.equal(
        d.unitOfWork.depth(),
        0,
        'the location directory is asked with the transaction closed',
      );
      asked.push(`${warehouseId.value}|${locationId.value}`);
      return true;
    },
  };

  await register(
    { ...d, locations },
    {
      ...enteringDto,
      reason: 'adjustment',
      originWarehouseId: 'WH-1',
      originLocationId: 'LOC-1',
      destinationWarehouseId: 'WH-2',
      destinationLocationId: 'LOC-2',
    },
  );

  assert.deepEqual(asked, ['WH-1|LOC-1', 'WH-2|LOC-2']);
});

test('a movement without a location never asks the location directory', async () => {
  const d = deps();

  await register(d, enteringDto);

  assert.deepEqual(d.locations.asked(), []);
});

/** Salida del par con la referencia que nombra una reserva activa: el hecho que la consume. */
function saleDto(overrides = {}) {
  return {
    ...enteringDto,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    quantity: 4,
    ...overrides,
  };
}

test('an outbound movement with the reference of an active reservation consumes it', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [],
    undefined,
    [reservationOf('RES-1', 4)],
  );
  const consuming = {
    ...d,
    reservations: {
      ...d.reservations,
      writer: {
        ...d.reservations.writer,
        updateStatus: async (id, status) => {
          // El hecho y el estado de la reserva son una sola cosa: el consumo ocurre adentro.
          assert.ok(
            d.unitOfWork.depth() > 0,
            'the reservation is consumed inside the unit of work',
          );
          return d.reservations.writer.updateStatus(id, status);
        },
      },
    },
  };

  const result = await register(consuming, saleDto({ reference: 'REF-RES-1' }));

  assert.equal(result.status, 'recorded');
  assert.equal(result.movement.reference, 'REF-RES-1');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 6);
  assert.equal(d.reservations.get('RES-1').status, 'consumed');
  assert.deepEqual(d.reservations.active(), []);
  // Una lectura de existencias, una de reservas, una escritura de existencias y una de estado.
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 1,
    saveMany: 1,
  });
  assert.deepEqual(d.reservations.calls(), { findById: 0, findActiveFor: 1, findByReference: 0 });
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 1 });
});

test('a sale with its own reservation succeeds even when another order reserved part of the pair', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [],
    undefined,
    [reservationOf('RES-A', 3), reservationOf('RES-B', 4)],
  );

  // La fisica menos las dos reservas (3) no alcanza para 4; sin la propia, quedan 7 disponibles.
  const result = await register(d, saleDto({ reference: 'REF-RES-B' }));

  assert.equal(result.status, 'recorded');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 6);
  assert.equal(d.reservations.get('RES-B').status, 'consumed');
  assert.deepEqual(
    d.reservations.active().map((reservation) => reservation.id.value),
    ['RES-A'],
  );
});

test('an outbound movement without a reservation fails when another order leaves the available short', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [],
    undefined,
    [reservationOf('RES-A', 8)],
  );

  await assert.rejects(
    register(d, saleDto({ quantity: 5 })),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.name === 'InsufficientAvailableStockError' &&
      error.available === 2 &&
      error.requested === 5 &&
      error.pair.articleId.value === 'ART-1' &&
      error.pair.warehouseId.value === 'WH-1',
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
  assert.equal(d.stocks.calls().saveMany, 0);
  assert.equal(d.reservations.get('RES-A').status, 'active');
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0 });
});

test('an outbound movement whose reservation does not cover its quantity fails and keeps it active', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [],
    undefined,
    [reservationOf('RES-1', 3)],
  );

  await assert.rejects(
    register(d, saleDto({ quantity: 5, reference: 'REF-RES-1' })),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.name === 'InsufficientAvailableStockError' &&
      error.available === 3 &&
      error.requested === 5,
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 10);
  assert.equal(d.stocks.calls().saveMany, 0);
  assert.equal(d.reservations.get('RES-1').status, 'active');
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0 });
});

test('an inbound movement never consumes anything and never fails for availability', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [],
    undefined,
    [reservationOf('RES-1', 10)],
  );

  const result = await register(d, { ...enteringDto, quantity: 5, reference: 'REF-RES-1' });

  assert.equal(result.status, 'recorded');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 15);
  assert.equal(d.reservations.get('RES-1').status, 'active');
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0 });
  // Una entrada no compite con ninguna reserva: ni siquiera las consulta.
  assert.equal(d.reservations.calls().findActiveFor, 0);
});

test('a transfer checks only the origin and succeeds when the destination holds reservations', async () => {
  const d = deps(
    [
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 }),
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 3 }),
    ],
    undefined,
    'none',
    [],
    undefined,
    [reservationOf('RES-D', 30, 'active', { warehouseId: 'WH-2' })],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
    quantity: 4,
    reference: 'REF-RES-D',
  });

  assert.equal(result.status, 'recorded');
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 6);
  assert.equal(d.stocks.get('ART-1', 'WH-2').quantity.value, 7);
  // La reserva del destino no se consume: el unico lado que sale es el origen.
  assert.equal(d.reservations.get('RES-D').status, 'active');
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0 });
});

test('a replay does not consume and does not read the reservations', async () => {
  const d = deps(
    [new Stock({ articleId: 'ART-1', warehouseId: 'WH-1', quantity: 10 })],
    undefined,
    'none',
    [],
    undefined,
    [reservationOf('RES-1', 4)],
  );
  const dto = saleDto({ reference: 'REF-RES-1' });

  const first = await register(d, dto);
  const second = await register(d, dto);

  assert.equal(first.status, 'recorded');
  assert.equal(second.status, 'alreadyRecorded');
  assert.equal(d.reservations.get('RES-1').status, 'consumed');
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 1 });
  assert.equal(d.reservations.calls().findActiveFor, 1);
  assert.equal(d.stocks.calls().findByPairs, 1);
  assert.equal(d.stocks.get('ART-1', 'WH-1').quantity.value, 6);
});
