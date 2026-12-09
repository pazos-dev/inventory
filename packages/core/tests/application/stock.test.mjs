import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  ArticleIdError,
  LocationError,
  LocationId,
  LotId,
  LotIdError,
  pairIdentity,
  Stock,
  StockQueries,
  stockIdentity,
  WarehouseError,
  WarehouseId,
} from '../../dist/index.js';

const article = 'ART-1';
const otherArticle = 'ART-2';
const first = 'WH-1';
const second = 'WH-2';
const lot = 'LOT-1';
const otherLot = 'LOT-2';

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

/**
 * Doble en memoria de los dos puertos: el lector y el repositorio comparten el mismo mapa, asi el
 * sembrado del repositorio se lee por el puerto de consulta. Cuenta cada peticion para fijar que una
 * consulta no escribe y que no toca el puerto cuando la identidad es invalida.
 */
function createStore(initial = []) {
  const stocks = new Map(initial.map((item) => [stockKey(item), item]));
  const calls = { findMany: 0, findByArticle: 0, saveMany: 0 };

  const reader = {
    findMany: async (keys) => {
      calls.findMany += 1;
      return keys.flatMap(({ articleId, warehouseId, lotId, locationId }) => {
        const found = stocks.get(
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
      return [...stocks.values()].filter(
        (item) =>
          item.articleId.equals(articleId) &&
          (filter?.warehouseId === undefined || item.warehouseId.equals(filter.warehouseId)) &&
          (filter?.locationId === undefined || item.locationId?.equals(filter.locationId) === true),
      );
    },
    findByPairs: async (pairs) =>
      [...stocks.values()].filter((item) =>
        pairs.some(
          (pair) =>
            item.articleId.equals(pair.articleId) && item.warehouseId.equals(pair.warehouseId),
        ),
      ),
    existsInWarehouse: async (warehouseId) =>
      [...stocks.values()].some((item) => item.warehouseId.equals(warehouseId)),
  };

  const repository = {
    ...reader,
    // En memoria no hay concurrencia que frenar: el doble no bloquea nada.
    lockByPairs: async () => {},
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

  return { findMany: refuse, findByArticle: refuse, findByPairs: refuse, existsInWarehouse: refuse };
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
  assert.deepEqual(store.calls, { findMany: 1, findByArticle: 0, saveMany: 0 });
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

  const listed = await StockQueries.list(store.reader, { articleId: article, warehouseId: first });

  assert.equal(listed.length, 3);
  assert.deepEqual(
    new Set(listed.map((item) => item.lotId?.value ?? 'none')),
    new Set(['none', lot, otherLot]),
  );
  assert.ok(
    listed.every((item) => item.articleId.value === article && item.warehouseId.value === first),
  );
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, saveMany: 0 });
});

test('listing without a warehouse returns the article across every warehouse', async () => {
  const store = seededStore();

  const listed = await StockQueries.list(store.reader, { articleId: article });

  // Los tres lotes del primer almacen y la existencia sin lote del segundo; ni un almacen de menos.
  assert.equal(listed.length, 4);
  assert.deepEqual(
    new Set(listed.map((item) => item.warehouseId.value)),
    new Set([first, second]),
  );
  assert.ok(listed.every((item) => item.articleId.value === article));
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, saveMany: 0 });
});

test('listing an article that has nothing answers an empty list', async () => {
  const store = seededStore();

  const noArticle = await StockQueries.list(store.reader, { articleId: 'ART-9' });
  const noPair = await StockQueries.list(store.reader, {
    articleId: article,
    warehouseId: 'WH-9',
  });

  assert.deepEqual(noArticle, []);
  assert.deepEqual(noPair, []);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 2, saveMany: 0 });
});

test('totalling a warehouse sums the quantities of its lots', async () => {
  const store = seededStore();

  const total = await StockQueries.total(store.reader, { articleId: article, warehouseId: first });

  // 5 + 7 + 11, la existencia sin lote incluida.
  assert.equal(total.value, 23);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, saveMany: 0 });
});

test('totalling without a warehouse sums every warehouse of the article', async () => {
  const store = seededStore();

  const total = await StockQueries.total(store.reader, { articleId: article });

  // Los 23 del primer almacen mas los 17 del segundo.
  assert.equal(total.value, 40);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, saveMany: 0 });
});

test('totalling an article that has nothing answers zero', async () => {
  const store = seededStore();

  const noArticle = await StockQueries.total(store.reader, { articleId: 'ART-9' });
  const noPair = await StockQueries.total(store.reader, {
    articleId: article,
    warehouseId: 'WH-9',
  });

  assert.equal(noArticle.value, 0);
  assert.equal(noPair.value, 0);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 2, saveMany: 0 });
});

test('listing a location returns only the stocks placed there', async () => {
  const store = createStore([
    stock(article, first, null, 5),
    stock(article, first, null, 7, 'LOC-1'),
    stock(article, first, lot, 11, 'LOC-1'),
    stock(article, first, null, 13, 'LOC-2'),
    stock(otherArticle, first, null, 17, 'LOC-1'),
  ]);

  const listed = await StockQueries.list(store.reader, {
    articleId: article,
    locationId: ' LOC-1 ',
  });

  assert.equal(listed.length, 2);
  assert.ok(
    listed.every(
      (item) => item.articleId.value === article && item.locationId.value === 'LOC-1',
    ),
  );
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, saveMany: 0 });
});

test('listing with both filters narrows to that warehouse and that location', async () => {
  const store = createStore([
    stock(article, first, null, 5, 'LOC-1'),
    stock(article, second, null, 7, 'LOC-1'),
    stock(article, first, null, 11, 'LOC-2'),
  ]);

  const listed = await StockQueries.list(store.reader, {
    articleId: article,
    warehouseId: second,
    locationId: 'LOC-1',
  });

  assert.equal(listed.length, 1);
  assert.equal(listed[0].warehouseId.value, second);
  assert.equal(listed[0].locationId.value, 'LOC-1');
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, saveMany: 0 });
});

test('totalling a location sums only the stocks of that location', async () => {
  const store = createStore([
    stock(article, first, null, 5),
    stock(article, first, null, 7, 'LOC-1'),
    stock(article, first, lot, 11, 'LOC-1'),
    stock(article, second, null, 13, 'LOC-2'),
  ]);

  const total = await StockQueries.total(store.reader, { articleId: article, locationId: 'LOC-1' });

  // 7 + 11 del articulo en esa ubicacion, este donde este su almacen; la otra ubicacion y la que no
  // esta ubicada quedan afuera.
  assert.equal(total.value, 18);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, saveMany: 0 });
});

test('a location with nothing answers an empty list and zero', async () => {
  const store = seededStore();

  const listed = await StockQueries.list(store.reader, { articleId: article, locationId: 'LOC-9' });
  const total = await StockQueries.total(store.reader, { articleId: article, locationId: 'LOC-9' });

  assert.deepEqual(listed, []);
  assert.equal(total.value, 0);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 2, saveMany: 0 });
});

test('totalling uses the same read as listing', async () => {
  const store = seededStore();
  const input = { articleId: article, warehouseId: first };

  const total = await StockQueries.total(store.reader, input);
  const listed = await StockQueries.list(store.reader, input);

  // El total sale de las mismas existencias que el listado: una lectura por respuesta, sin camino propio.
  assert.equal(total.value, listed.reduce((sum, item) => sum + item.quantity.value, 0));
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 2, saveMany: 0 });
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
    () => StockQueries.list(createForbiddenReader(), { articleId: ' ', warehouseId: first }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
});

test('listing with an invalid warehouse id fails before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.list(createForbiddenReader(), { articleId: article, warehouseId: '  ' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('totalling with an invalid warehouse id fails before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.total(createForbiddenReader(), { articleId: article, warehouseId: '  ' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('listing with an invalid location id fails before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.list(createForbiddenReader(), { articleId: article, locationId: '  ' }),
    (error) =>
      error instanceof LocationError &&
      error.name === 'InvalidLocationIdError' &&
      error.message === 'location id must be a non-empty string',
  );
});

test('totalling with an invalid location id fails before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.total(createForbiddenReader(), { articleId: article, locationId: ' ' }),
    (error) => error instanceof LocationError && error.name === 'InvalidLocationIdError',
  );
});

test('reading a stock with a location returns the stock of that location', async () => {
  const store = createStore([
    stock(article, first, null, 5),
    stock(article, first, null, 7, 'LOC-1'),
    stock(article, first, null, 11, 'LOC-2'),
  ]);

  const found = await StockQueries.get(store.reader, {
    articleId: article,
    warehouseId: first,
    locationId: ' LOC-1 ',
  });

  assert.ok(found instanceof Stock);
  assert.equal(found.locationId.value, 'LOC-1');
  assert.equal(found.quantity.value, 7);
  assert.deepEqual(store.calls, { findMany: 1, findByArticle: 0, saveMany: 0 });
});

test('reading without a location reads the stock with no location, not the located ones', async () => {
  const store = createStore([stock(article, first, null, 5), stock(article, first, null, 7, 'LOC-1')]);

  const found = await StockQueries.get(store.reader, { articleId: article, warehouseId: first });

  assert.ok(found instanceof Stock);
  assert.equal(found.locationId, null);
  assert.equal(found.quantity.value, 5);
});

test('reading with an invalid location id fails before asking the reader', async () => {
  await assert.rejects(
    () =>
      StockQueries.get(createForbiddenReader(), {
        articleId: article,
        warehouseId: first,
        locationId: '  ',
      }),
    (error) =>
      error instanceof LocationError &&
      error.name === 'InvalidLocationIdError' &&
      error.message === 'location id must be a non-empty string',
  );
});

/** La clave de una existencia tal como la escriben el registro, la reconstruccion y el adaptador. */
function identityOf(articleId, warehouseId, lotId = null, locationId = null) {
  return stockIdentity(new ArticleId(articleId), {
    warehouseId: new WarehouseId(warehouseId),
    lotId: lotId === null ? null : new LotId(lotId),
    locationId: locationId === null ? null : new LocationId(locationId),
  });
}

test('the stock identity is a JSON tuple of the four values', () => {
  // La forma es parte del contrato: dos adaptadores que guardan esta clave en memoria tienen que
  // coincidir, y el texto de hoy es el que hay guardado.
  assert.equal(identityOf(article, first), '["ART-1","WH-1",null,null]');
  assert.equal(identityOf(article, first, lot, 'LOC-1'), '["ART-1","WH-1","LOT-1","LOC-1"]');
});

test('the stock identity keeps apart the stocks that only differ in their lot or location', () => {
  const identities = [
    identityOf(article, first),
    identityOf(article, first, lot),
    identityOf(article, first, null, 'LOC-1'),
    identityOf(article, first, lot, 'LOC-1'),
    identityOf(article, second, lot, 'LOC-1'),
    identityOf(otherArticle, first, lot, 'LOC-1'),
  ];

  // Dos existencias con la misma clave son una sola: el registro pisaria una con la otra.
  assert.equal(new Set(identities).size, identities.length);
});

test('the pair identity is a JSON tuple that no identifier can forge', () => {
  assert.equal(pairIdentity(new ArticleId(article), new WarehouseId(first)), '["ART-1","WH-1"]');

  // Con una concatenacion, `a|b` + `c` y `a` + `b|c` serian el mismo par.
  assert.notEqual(
    pairIdentity(new ArticleId('a|b'), new WarehouseId('c')),
    pairIdentity(new ArticleId('a'), new WarehouseId('b|c')),
  );
});
