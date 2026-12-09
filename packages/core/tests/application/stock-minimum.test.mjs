import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleIdError,
  StockMinimum,
  StockMinimumCommands,
  StockMinimumQueries,
  WarehouseError,
} from '../../dist/index.js';

const article = 'ART-1';
const otherArticle = 'ART-2';
const first = 'WH-1';
const second = 'WH-2';

function key(articleId, warehouseId) {
  return JSON.stringify([articleId, warehouseId]);
}

function minimum(articleId, warehouseId, value) {
  return new StockMinimum({ articleId, warehouseId, minimum: value });
}

/**
 * Doble en memoria del lector y del escritor: comparten el mapa, asi lo que guarda un comando lo lee
 * la consulta. Cuenta cada peticion para fijar que una operacion no pregunta antes de escribir ni
 * toca el puerto cuando la identidad es invalida.
 */
function createStore(initial = []) {
  const minimums = new Map(
    initial.map((item) => [key(item.articleId.value, item.warehouseId.value), item]),
  );
  const calls = { findMany: 0, save: 0, remove: 0 };

  const reader = {
    findMany: async (keys) => {
      calls.findMany += 1;
      return keys.flatMap(({ articleId, warehouseId }) => {
        const found = minimums.get(key(articleId.value, warehouseId.value));
        return found === undefined ? [] : [found];
      });
    },
  };

  const writer = {
    save: async (item) => {
      calls.save += 1;
      minimums.set(key(item.articleId.value, item.warehouseId.value), item);
    },
    remove: async ({ articleId, warehouseId }) => {
      calls.remove += 1;
      minimums.delete(key(articleId.value, warehouseId.value));
    },
  };

  return {
    reader,
    writer,
    calls,
    get: (articleId, warehouseId) => minimums.get(key(articleId, warehouseId)) ?? null,
    size: () => minimums.size,
  };
}

/** Puertos que fallan si los tocan: la identidad se valida antes de pedirle algo al adaptador. */
function createForbiddenStore() {
  const refuse = () => {
    throw new Error('the port must not be asked with an invalid identity');
  };

  return { reader: { findMany: refuse }, writer: { save: refuse, remove: refuse } };
}

test('setting a minimum saves it once and reading it back returns it', async () => {
  const store = createStore();

  const saved = await StockMinimumCommands.set(store.writer, {
    articleId: ' ART-1 ',
    warehouseId: ' WH-1 ',
    minimum: 5,
  });
  const found = await StockMinimumQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.ok(saved instanceof StockMinimum);
  assert.ok(found instanceof StockMinimum);
  assert.equal(found.articleId.value, article);
  assert.equal(found.warehouseId.value, first);
  assert.equal(found.minimum.value, 5);
  assert.deepEqual(store.calls, { findMany: 1, save: 1, remove: 0 });
});

test('setting the same pair twice keeps the last minimum and does not duplicate it', async () => {
  const store = createStore();

  await StockMinimumCommands.set(store.writer, {
    articleId: article,
    warehouseId: first,
    minimum: 5,
  });
  await StockMinimumCommands.set(store.writer, {
    articleId: article,
    warehouseId: first,
    minimum: 9,
  });

  assert.equal(store.get(article, first).minimum.value, 9);
  assert.equal(store.size(), 1);
});

test('a pair without a minimum answers null', async () => {
  const store = createStore([minimum(article, first, 5)]);

  const found = await StockMinimumQueries.get(store.reader, {
    articleId: otherArticle,
    warehouseId: second,
  });

  assert.equal(found, null);
});

test('removing a minimum deletes it', async () => {
  const store = createStore([minimum(article, first, 5)]);

  await StockMinimumCommands.remove(store.writer, { articleId: article, warehouseId: first });
  const found = await StockMinimumQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
  });

  assert.equal(found, null);
  assert.equal(store.size(), 0);
  assert.deepEqual(store.calls, { findMany: 1, save: 0, remove: 1 });
});

test('listing minimums asks the reader once for the whole set of keys', async () => {
  const store = createStore([minimum(article, first, 5), minimum(otherArticle, first, 7)]);

  const found = await StockMinimumQueries.list(store.reader, [
    { articleId: article, warehouseId: first },
    { articleId: otherArticle, warehouseId: first },
    { articleId: otherArticle, warehouseId: second },
  ]);

  assert.deepEqual(
    found.map((item) => `${item.articleId.value}|${item.warehouseId.value}`).sort(),
    [`${article}|${first}`, `${otherArticle}|${first}`].sort(),
  );
  assert.deepEqual(store.calls, { findMany: 1, save: 0, remove: 0 });
});

test('an invalid identity is rejected before the port is asked', async () => {
  const store = createForbiddenStore();

  await assert.rejects(
    () =>
      StockMinimumCommands.set(store.writer, {
        articleId: '   ',
        warehouseId: first,
        minimum: 5,
      }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
  await assert.rejects(
    () => StockMinimumCommands.remove(store.writer, { articleId: article, warehouseId: '' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
  await assert.rejects(
    () => StockMinimumQueries.get(store.reader, { articleId: '  ', warehouseId: first }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
  await assert.rejects(
    () => StockMinimumQueries.list(store.reader, [{ articleId: article, warehouseId: ' ' }]),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});
