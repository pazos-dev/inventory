import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleIdError,
  LotIdError,
  Stock,
  StockQueries,
  WarehouseError,
} from '../../dist/index.js';

const article = 'ART-1';
const otherArticle = 'ART-2';
const first = 'WH-1';
const second = 'WH-2';
const lot = 'LOT-1';
const otherLot = 'LOT-2';

function stock(articleId, warehouseId, lotId, quantity) {
  return new Stock({ articleId, warehouseId, lotId, quantity });
}

function stockKey(item) {
  return JSON.stringify([
    item.articleId.value,
    item.warehouseId.value,
    item.lotId?.value ?? null,
  ]);
}

/**
 * Doble en memoria de los dos puertos: el lector y el repositorio comparten el mismo mapa, asi el
 * sembrado del repositorio se lee por el puerto de consulta. Cuenta cada peticion para fijar que una
 * consulta no escribe y que no toca el puerto cuando la identidad es invalida.
 */
function createStore(initial = []) {
  const stocks = new Map(initial.map((item) => [stockKey(item), item]));
  const calls = { findMany: 0, findByArticleAndWarehouse: 0, saveMany: 0 };

  const reader = {
    findMany: async (keys) => {
      calls.findMany += 1;
      return keys.flatMap(({ articleId, warehouseId, lotId }) => {
        const found = stocks.get(
          JSON.stringify([articleId.value, warehouseId.value, lotId?.value ?? null]),
        );
        return found === undefined ? [] : [found];
      });
    },
    findByArticleAndWarehouse: async (articleId, warehouseId) => {
      calls.findByArticleAndWarehouse += 1;
      return [...stocks.values()].filter(
        (item) => item.articleId.equals(articleId) && item.warehouseId.equals(warehouseId),
      );
    },
  };

  const repository = {
    ...reader,
    saveMany: async (batch) => {
      calls.saveMany += 1;
      for (const item of batch) {
        stocks.set(stockKey(item), item);
      }
    },
  };

  return { reader, repository, calls };
}

/** Lector que falla si lo tocan: la identidad se valida antes de pedirle algo al puerto. */
function createForbiddenReader() {
  const refuse = () => {
    throw new Error('the reader must not be asked with an invalid identity');
  };

  return { findMany: refuse, findByArticleAndWarehouse: refuse };
}

function seededStore() {
  return createStore([
    stock(article, first, null, 5),
    stock(article, first, lot, 7),
    stock(article, first, otherLot, 11),
    stock(otherArticle, first, lot, 13),
    stock(article, second, null, 17),
  ]);
}

test('reading a stock returns the one of that lot', async () => {
  const store = seededStore();

  const found = await StockQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
    lotId: lot,
  });

  assert.ok(found instanceof Stock);
  assert.equal(found.articleId.value, article);
  assert.equal(found.warehouseId.value, first);
  assert.equal(found.lotId.value, lot);
  assert.equal(found.quantity.value, 7);
  assert.deepEqual(store.calls, { findMany: 1, findByArticleAndWarehouse: 0, saveMany: 0 });
});

test('reading a stock without a lot reads the existence without lot', async () => {
  const store = seededStore();

  const omitted = await StockQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
  });
  const explicit = await StockQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
    lotId: null,
  });

  assert.ok(omitted instanceof Stock);
  assert.equal(omitted.lotId, null);
  assert.equal(omitted.quantity.value, 5);
  assert.ok(explicit instanceof Stock);
  assert.equal(explicit.lotId, null);
  assert.equal(store.calls.findMany, 2);
});

test('reading an absent lot answers null', async () => {
  const store = seededStore();

  const missing = await StockQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
    lotId: 'LOT-9',
  });

  assert.equal(missing, null);
  assert.equal(store.calls.findMany, 1);
});

test('reading an absent article and warehouse pair answers null', async () => {
  const store = seededStore();

  const missing = await StockQueries.get(store.reader, {
    articleId: article,
    warehouseId: 'WH-9',
    lotId: lot,
  });

  assert.equal(missing, null);
  assert.equal(store.calls.findMany, 1);
});

test('listing by warehouse returns the two lots plus the stock without lot', async () => {
  const store = seededStore();

  const listed = await StockQueries.listByArticleAndWarehouse(store.reader, article, first);

  assert.equal(listed.length, 3);
  assert.deepEqual(
    new Set(listed.map((item) => item.lotId?.value ?? 'none')),
    new Set(['none', lot, otherLot]),
  );
  assert.ok(
    listed.every((item) => item.articleId.value === article && item.warehouseId.value === first),
  );
  assert.deepEqual(store.calls, { findMany: 0, findByArticleAndWarehouse: 1, saveMany: 0 });
});

test('reading with an invalid article id fails before asking the reader', async () => {
  await assert.rejects(
    () =>
      StockQueries.get(createForbiddenReader(), {
        articleId: '   ',
        warehouseId: first,
        lotId: lot,
      }),
    (error) =>
      error instanceof ArticleIdError &&
      error.name === 'InvalidArticleIdError' &&
      error.message === 'article id must be a non-empty string',
  );
});

test('reading with an invalid warehouse id fails before asking the reader', async () => {
  await assert.rejects(
    () =>
      StockQueries.get(createForbiddenReader(), {
        articleId: article,
        warehouseId: '  ',
        lotId: lot,
      }),
    (error) =>
      error instanceof WarehouseError &&
      error.name === 'InvalidWarehouseIdError' &&
      error.message === 'warehouse id must be a non-empty string',
  );
});

test('reading with an invalid lot id fails before asking the reader', async () => {
  await assert.rejects(
    () =>
      StockQueries.get(createForbiddenReader(), {
        articleId: article,
        warehouseId: first,
        lotId: '',
      }),
    (error) =>
      error instanceof LotIdError &&
      error.name === 'InvalidLotIdError' &&
      error.message === 'lot id must be a non-empty string',
  );
});

test('listing with an invalid article id fails before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.listByArticleAndWarehouse(createForbiddenReader(), ' ', first),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
});

test('listing with an invalid warehouse id fails before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.listByArticleAndWarehouse(createForbiddenReader(), article, '  '),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});
