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

/** Una pagina holgada: mas grande que cualquier siembra de estos casos. */
const all = 10;

function page(limit, offset) {
  return { limit, offset };
}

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

/** Texto o nulo: el nulo va primero, como lo declara el contrato de la lectura por articulo. */
function compareNullableText(left, right) {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;

  return left < right ? -1 : 1;
}

/** La terna del contrato: almacen, despues lote con los nulos primero, despues ubicacion. */
function compareStockOrder(left, right) {
  if (left.warehouseId.value !== right.warehouseId.value) {
    return left.warehouseId.value < right.warehouseId.value ? -1 : 1;
  }

  return compareNullableText(left.lotId?.value ?? null, right.lotId?.value ?? null) ||
    compareNullableText(left.locationId?.value ?? null, right.locationId?.value ?? null);
}

function hasStockKey(item, after) {
  return (
    item.warehouseId.value === after.warehouseId.value &&
    (item.lotId?.value ?? null) === (after.lotId?.value ?? null) &&
    (item.locationId?.value ?? null) === (after.locationId?.value ?? null)
  );
}

/**
 * Doble en memoria de los dos puertos: el lector y el repositorio comparten el mismo mapa, asi el
 * sembrado del repositorio se lee por el puerto de consulta. Cuenta cada peticion para fijar que una
 * consulta no escribe y que no toca el puerto cuando la identidad es invalida.
 */
function createStore(initial = []) {
  const stocks = new Map(initial.map((item) => [stockKey(item), item]));
  const calls = { findMany: 0, findByArticle: 0, findByArticleAfter: 0, saveMany: 0 };
  let asked = null;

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
    // Offset sobre la terna del contrato: el que pagina no lleva cursor, lleva el salto.
    findByArticle: async (articleId, query, filter) => {
      calls.findByArticle += 1;
      asked = {
        articleId: articleId.value,
        limit: query.limit,
        offset: query.offset,
        warehouseId: filter?.warehouseId?.value ?? null,
        locationId: filter?.locationId?.value ?? null,
      };

      return matching(articleId, filter).slice(query.offset, query.offset + query.limit);
    },
    // Keyset sobre la terna del contrato: desde el cursor hasta el final, nunca desde el principio.
    findByArticleAfter: async (articleId, after, limit, filter) => {
      calls.findByArticleAfter += 1;
      asked = {
        articleId: articleId.value,
        after:
          after === null
            ? null
            : [
                after.warehouseId.value,
                after.lotId?.value ?? null,
                after.locationId?.value ?? null,
              ],
        limit,
        warehouseId: filter?.warehouseId?.value ?? null,
        locationId: filter?.locationId?.value ?? null,
      };

      const ordered = matching(articleId, filter);

      if (after === null) {
        return ordered.slice(0, limit);
      }

      const cursor = ordered.findIndex((item) => hasStockKey(item, after));
      // Un cursor que no existe no puede responder una pagina vacia: cortaria la lectura.
      if (cursor === -1) {
        throw new Error(`there is no stock with the key of ${after.warehouseId.value}`);
      }

      return ordered.slice(cursor + 1, cursor + 1 + limit);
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

  /** Las existencias del articulo que el filtro deja pasar, en el orden del contrato. */
  function matching(articleId, filter) {
    return [...stocks.values()]
      .filter(
        (item) =>
          item.articleId.equals(articleId) &&
          (filter?.warehouseId === undefined || item.warehouseId.equals(filter.warehouseId)) &&
          (filter?.locationId === undefined ||
            item.locationId?.equals(filter.locationId) === true),
      )
      .sort(compareStockOrder);
  }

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

  return { reader, repository, calls, asked: () => asked };
}

/** Lector que falla si lo tocan: la identidad se valida antes de pedirle algo al puerto. */
function createForbiddenReader() {
  const refuse = () => {
    throw new Error('the reader must not be asked with an invalid identity');
  };

  return { findMany: refuse, findByArticle: refuse, findByArticleAfter: refuse, findByPairs: refuse, existsInWarehouse: refuse };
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
  assert.deepEqual(store.calls, { findMany: 1, findByArticle: 0, findByArticleAfter: 0, saveMany: 0 });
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

  const listed = await StockQueries.list(
    store.reader,
    { articleId: article, warehouseId: first },
    page(all, 0),
  );

  assert.equal(listed.items.length, 3);
  assert.deepEqual(
    new Set(listed.items.map((item) => item.lotId?.value ?? 'none')),
    new Set(['none', lot, otherLot]),
  );
  assert.ok(
    listed.items.every(
      (item) => item.articleId.value === article && item.warehouseId.value === first,
    ),
  );
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, findByArticleAfter: 0, saveMany: 0 });
});

test('listing without a warehouse returns the article across every warehouse', async () => {
  const store = seededStore();

  const listed = await StockQueries.list(store.reader, { articleId: article }, page(all, 0));

  // Los tres lotes del primer almacen y la existencia sin lote del segundo; ni un almacen de menos.
  assert.equal(listed.items.length, 4);
  assert.deepEqual(
    new Set(listed.items.map((item) => item.warehouseId.value)),
    new Set([first, second]),
  );
  assert.ok(listed.items.every((item) => item.articleId.value === article));
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, findByArticleAfter: 0, saveMany: 0 });
});

test('listing an article that has nothing answers an empty list', async () => {
  const store = seededStore();

  const noArticle = await StockQueries.list(store.reader, { articleId: 'ART-9' }, page(all, 0));
  const noPair = await StockQueries.list(
    store.reader,
    { articleId: article, warehouseId: 'WH-9' },
    page(all, 0),
  );

  assert.deepEqual(noArticle.items, []);
  assert.deepEqual(noPair.items, []);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 2, findByArticleAfter: 0, saveMany: 0 });
});

test('listing asks one more than the limit and reports whether the article continues', async () => {
  const store = seededStore();

  const found = await StockQueries.list(
    store.reader,
    { articleId: article, warehouseId: first },
    page(2, 0),
  );

  // La pagina devuelve lo pedido y el caso de uso pide uno mas para saber si queda algo sin un COUNT.
  assert.equal(found.items.length, 2);
  assert.equal(found.hasMore, true);
  assert.deepEqual(store.asked(), {
    articleId: article,
    limit: 3,
    offset: 0,
    warehouseId: first,
    locationId: null,
  });
});

test('listing by cursor asks one more than the limit and reports whether the article continues', async () => {
  const store = seededStore();

  const found = await StockQueries.listAfter(
    store.reader,
    { articleId: article, warehouseId: first },
    null,
    2,
  );

  assert.equal(found.items.length, 2);
  assert.equal(found.hasMore, true);
  assert.deepEqual(store.asked(), {
    articleId: article,
    after: null,
    limit: 3,
    warehouseId: first,
    locationId: null,
  });
});

test('listing by cursor continues from the last stock it returned', async () => {
  const store = seededStore();
  const input = { articleId: article, warehouseId: first };

  const head = await StockQueries.listAfter(store.reader, input, null, 2);
  const last = head.items[head.items.length - 1];
  assert.ok(last !== undefined);

  const tail = await StockQueries.listAfter(
    store.reader,
    input,
    {
      warehouseId: last.warehouseId.value,
      lotId: last.lotId?.value ?? null,
      locationId: last.locationId?.value ?? null,
    },
    2,
  );

  // El cursor es la clave de la ultima fila devuelta: la pagina siguiente empieza despues de ella y
  // no repite lo ya leido.
  assert.deepEqual(store.asked(), {
    articleId: article,
    after: [last.warehouseId.value, last.lotId?.value ?? null, last.locationId?.value ?? null],
    limit: 3,
    warehouseId: first,
    locationId: null,
  });
  assert.equal(
    tail.items.some((item) => stockKey(item) === stockKey(last)),
    false,
  );
  assert.equal(tail.hasMore, false);
  assert.equal(head.items.length + tail.items.length, 3);
});

test('listing by cursor with an invalid cursor fails before asking the reader', async () => {
  const store = seededStore();
  const input = { articleId: article, warehouseId: first };

  await assert.rejects(
    () => StockQueries.listAfter(createForbiddenReader(), input, { warehouseId: '  ' }, all),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
  await assert.rejects(
    () =>
      StockQueries.listAfter(createForbiddenReader(), input, { warehouseId: first, lotId: '' }, all),
    (error) => error instanceof LotIdError && error.name === 'InvalidLotIdError',
  );
  await assert.rejects(
    () =>
      StockQueries.listAfter(
        createForbiddenReader(),
        input,
        { warehouseId: first, locationId: '  ' },
        all,
      ),
    (error) => error instanceof LocationError && error.name === 'InvalidLocationIdError',
  );

  assert.equal(store.calls.findByArticleAfter, 0);
});

test('listing rejects a limit over the ceiling before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.list(createForbiddenReader(), { articleId: article }, page(0, 0)),
    (error) => error.name === 'InvalidPageLimitError',
  );
});

test('listing with an invalid offset fails before asking the reader', async () => {
  await assert.rejects(
    () => StockQueries.list(createForbiddenReader(), { articleId: article }, page(1, -1)),
    (error) => error.name === 'InvalidPageOffsetError',
  );
});

test('totalling walks every page of the article', async () => {
  // Una existencia por lote, mas que el techo del flujo: la suma no entra en una sola lectura.
  const stocks = Array.from({ length: 1001 }, (_, index) =>
    stock(article, first, `LOT-${String(index).padStart(4, '0')}`, 1),
  );
  const store = createStore(stocks);

  const total = await StockQueries.total(store.reader, { articleId: article });

  // Recorre la secuencia entera con el cursor: dos paginas del techo del flujo, y ni una fila sumada
  // dos veces ni olvidada.
  assert.equal(total.value, 1001);
  assert.equal(store.calls.findByArticleAfter, 2);
  assert.equal(store.calls.findByArticle, 0);
});

test('totalling a warehouse sums the quantities of its lots', async () => {
  const store = seededStore();

  const total = await StockQueries.total(store.reader, { articleId: article, warehouseId: first });

  // 5 + 7 + 11, la existencia sin lote incluida.
  assert.equal(total.value, 23);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 0, findByArticleAfter: 1, saveMany: 0 });
});

test('totalling without a warehouse sums every warehouse of the article', async () => {
  const store = seededStore();

  const total = await StockQueries.total(store.reader, { articleId: article });

  // Los 23 del primer almacen mas los 17 del segundo.
  assert.equal(total.value, 40);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 0, findByArticleAfter: 1, saveMany: 0 });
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
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 0, findByArticleAfter: 2, saveMany: 0 });
});

test('listing a location returns only the stocks placed there', async () => {
  const store = createStore([
    stock(article, first, null, 5),
    stock(article, first, null, 7, 'LOC-1'),
    stock(article, first, lot, 11, 'LOC-1'),
    stock(article, first, null, 13, 'LOC-2'),
    stock(otherArticle, first, null, 17, 'LOC-1'),
  ]);

  const listed = await StockQueries.list(
    store.reader,
    { articleId: article, locationId: ' LOC-1 ' },
    page(all, 0),
  );

  assert.equal(listed.items.length, 2);
  assert.ok(
    listed.items.every(
      (item) => item.articleId.value === article && item.locationId.value === 'LOC-1',
    ),
  );
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, findByArticleAfter: 0, saveMany: 0 });
});

test('listing with both filters narrows to that warehouse and that location', async () => {
  const store = createStore([
    stock(article, first, null, 5, 'LOC-1'),
    stock(article, second, null, 7, 'LOC-1'),
    stock(article, first, null, 11, 'LOC-2'),
  ]);

  const listed = await StockQueries.list(
    store.reader,
    { articleId: article, warehouseId: second, locationId: 'LOC-1' },
    page(all, 0),
  );

  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].warehouseId.value, second);
  assert.equal(listed.items[0].locationId.value, 'LOC-1');
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, findByArticleAfter: 0, saveMany: 0 });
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
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 0, findByArticleAfter: 1, saveMany: 0 });
});

test('a location with nothing answers an empty list and zero', async () => {
  const store = seededStore();

  const listed = await StockQueries.list(
    store.reader,
    { articleId: article, locationId: 'LOC-9' },
    page(all, 0),
  );
  const total = await StockQueries.total(store.reader, { articleId: article, locationId: 'LOC-9' });

  assert.deepEqual(listed.items, []);
  assert.equal(total.value, 0);
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, findByArticleAfter: 1, saveMany: 0 });
});

test('totalling uses the same read as listing', async () => {
  const store = seededStore();
  const input = { articleId: article, warehouseId: first };

  const total = await StockQueries.total(store.reader, input);
  const listed = await StockQueries.list(store.reader, input, page(all, 0));

  // El total sale de las mismas existencias que el listado, asi que dice lo mismo que su secuencia.
  assert.equal(total.value, listed.items.reduce((sum, item) => sum + item.quantity.value, 0));
  assert.deepEqual(store.calls, { findMany: 0, findByArticle: 1, findByArticleAfter: 1, saveMany: 0 });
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
    () =>
      StockQueries.list(createForbiddenReader(), { articleId: ' ', warehouseId: first }, page(1, 0)),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
});

test('listing with an invalid warehouse id fails before asking the reader', async () => {
  await assert.rejects(
    () =>
      StockQueries.list(
        createForbiddenReader(),
        { articleId: article, warehouseId: '  ' },
        page(1, 0),
      ),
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
    () =>
      StockQueries.list(
        createForbiddenReader(),
        { articleId: article, locationId: '  ' },
        page(1, 0),
      ),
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
  assert.deepEqual(store.calls, { findMany: 1, findByArticle: 0, findByArticleAfter: 0, saveMany: 0 });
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
