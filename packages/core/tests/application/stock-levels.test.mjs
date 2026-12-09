import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleIdError,
  Quantity,
  Reservation,
  Stock,
  StockQueries,
  WarehouseError,
} from '../../dist/index.js';

const article = 'ART-1';
const otherArticle = 'ART-2';
const first = 'WH-1';
const second = 'WH-2';

function stock(lotId, quantity, locationId = null) {
  return new Stock({ articleId: article, warehouseId: first, lotId, locationId, quantity });
}

function reservationOf(id, quantity, { reference = `REF-${id}`, status = 'active' } = {}) {
  const reservation = new Reservation({
    id,
    articleId: article,
    warehouseId: first,
    lotId: null,
    locationId: null,
    quantity,
    reference,
    expiresAt: null,
  });

  return status === 'active' ? reservation : reservation.withStatus(status);
}

/** Doble del lector de existencias: solo responde por pares y cuenta cada lectura. */
function createStockReader(initial = []) {
  const stocks = [...initial];
  const calls = { findByPairs: 0 };
  let asked = [];

  return {
    reader: {
      findByPairs: async (pairs) => {
        calls.findByPairs += 1;
        asked = pairs;
        return stocks.filter((item) =>
          pairs.some(
            (pair) =>
              item.articleId.value === pair.articleId.value &&
              item.warehouseId.value === pair.warehouseId.value,
          ),
        );
      },
      existsInWarehouse: async (warehouseId) =>
        stocks.some((item) => item.warehouseId.value === warehouseId.value),
    },
    calls,
    asked: () => asked,
  };
}

/** Doble del lector de reservas: solo las activas de esos pares, sin orden y contando lecturas. */
function createReservationReader(initial = []) {
  const reservations = [...initial];
  const calls = { findActiveFor: 0 };
  let asked = [];

  return {
    reader: {
      findActiveFor: async (pairs) => {
        calls.findActiveFor += 1;
        asked = pairs;
        return reservations.filter(
          (reservation) =>
            reservation.status === 'active' &&
            pairs.some(
              (pair) =>
                reservation.articleId.value === pair.articleId.value &&
                reservation.warehouseId.value === pair.warehouseId.value,
            ),
        );
      },
    },
    calls,
    asked: () => asked,
  };
}

/** Lector que falla si lo tocan: la identidad se valida antes de pedirle algo al puerto. */
function forbiddenReader(kind) {
  const refuse = () => {
    throw new Error(`the ${kind} reader must not be asked with an invalid identity`);
  };

  return {
    stocks: { findByPairs: refuse, existsInWarehouse: refuse },
    reservations: { findActiveFor: refuse },
  };
}

/** Sembrado del par: tres existencias del articulo en el almacen y una de otro articulo. */
function seeded() {
  return {
    stocks: [
      stock(null, 5),
      stock('LOT-1', 7),
      stock('LOT-2', 11),
      new Stock({ articleId: otherArticle, warehouseId: first, lotId: null, quantity: 13 }),
      new Stock({ articleId: article, warehouseId: second, lotId: null, quantity: 17 }),
    ],
  };
}

test('levels without reservations answer the physical quantity as available', async () => {
  const stored = seeded();
  const stockReader = createStockReader(stored.stocks);
  const reservationReader = createReservationReader();

  const levels = await StockQueries.levels(stockReader.reader, reservationReader.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.ok(levels.physical instanceof Quantity);
  assert.ok(levels.reserved instanceof Quantity);
  assert.ok(levels.available instanceof Quantity);
  // 5 + 7 + 11: todos los lotes del par, y solo ese par.
  assert.equal(levels.physical.value, 23);
  assert.equal(levels.reserved.value, 0);
  assert.equal(levels.available.value, 23);
});

test('levels of a pair without stock answer zero on every level', async () => {
  const stockReader = createStockReader(seeded().stocks);
  const reservationReader = createReservationReader();

  const levels = await StockQueries.levels(stockReader.reader, reservationReader.reader, {
    articleId: article,
    warehouseId: 'WH-9',
  });

  assert.equal(levels.physical.value, 0);
  assert.equal(levels.reserved.value, 0);
  assert.equal(levels.available.value, 0);
});

test('levels add the active reservations of every reference', async () => {
  const stockReader = createStockReader(seeded().stocks);
  const reservationReader = createReservationReader([
    reservationOf('RES-1', 4, { reference: 'SALE-1' }),
    reservationOf('RES-2', 6, { reference: 'SALE-2' }),
  ]);

  const levels = await StockQueries.levels(stockReader.reader, reservationReader.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.equal(levels.physical.value, 23);
  assert.equal(levels.reserved.value, 10);
  assert.equal(levels.available.value, 13);
});

test('a released or consumed reservation does not count as reserved', async () => {
  const stockReader = createStockReader(seeded().stocks);
  const reservationReader = createReservationReader([
    reservationOf('RES-1', 4, { status: 'released' }),
    reservationOf('RES-2', 6, { status: 'consumed' }),
    reservationOf('RES-3', 2),
  ]);

  const levels = await StockQueries.levels(stockReader.reader, reservationReader.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.equal(levels.reserved.value, 2);
  assert.equal(levels.available.value, 21);
});

test('an over-reserved pair answers zero available and keeps the raw reserved', async () => {
  const stockReader = createStockReader([stock(null, 5)]);
  const reservationReader = createReservationReader([reservationOf('RES-1', 9)]);

  const levels = await StockQueries.levels(stockReader.reader, reservationReader.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.equal(levels.physical.value, 5);
  // La reserva guardada es lo que hay, aunque supere la fisica: solo la disponible se recorta.
  assert.equal(levels.reserved.value, 9);
  assert.equal(levels.available.value, 0);
});

test('levels with an invalid article id fail before asking any port', async () => {
  const { stocks, reservations } = forbiddenReader('stock');

  await assert.rejects(
    StockQueries.levels(stocks, reservations, { articleId: ' ', warehouseId: first }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
});

test('levels with an invalid warehouse id fail before asking any port', async () => {
  const { stocks, reservations } = forbiddenReader('reservation');

  await assert.rejects(
    StockQueries.levels(stocks, reservations, { articleId: article, warehouseId: '' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('levels read each port exactly once for the pair', async () => {
  const stockReader = createStockReader(seeded().stocks);
  const reservationReader = createReservationReader([reservationOf('RES-1', 4)]);

  await StockQueries.levels(stockReader.reader, reservationReader.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.deepEqual(stockReader.calls, { findByPairs: 1 });
  assert.deepEqual(reservationReader.calls, { findActiveFor: 1 });
  assert.deepEqual(
    stockReader.asked().map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`),
    [`${article}|${first}`],
  );
  assert.deepEqual(
    reservationReader.asked().map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`),
    [`${article}|${first}`],
  );
});
