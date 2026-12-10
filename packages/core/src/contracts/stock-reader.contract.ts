import { deepEqual, equal, ok, rejects } from 'node:assert/strict';
import test from 'node:test';

import type {
  StockFilter,
  StockKey,
  StockReader,
  StockRepository,
} from '../application/stock/index.js';
import type { PageQuery } from '../application/shared/index.js';
import { LocationId } from '../domain/location/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { LotId, Stock } from '../domain/stock/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

export interface StockReaderContractFactory {
  readonly createReader: () => StockReader | Promise<StockReader>;
  /**
   * Como deja el adaptador un lote ya escrito. Por defecto es el `saveMany` del lector cuando
   * tambien escribe; el adaptador de solo lectura pasa aca su propio camino.
   */
  readonly seedStocks?: (reader: StockReader, stocks: readonly Stock[]) => Promise<void>;
}

const article = new ArticleId('ART-1');
const otherArticle = new ArticleId('ART-2');
const first = new WarehouseId('WH-1');
const second = new WarehouseId('WH-2');
const unknown = new WarehouseId('WH-3');
const lot = new LotId('LOT-1');
const otherLot = new LotId('LOT-2');
const location = new LocationId('LOC-1');
const otherLocation = new LocationId('LOC-2');

/** Una pagina holgada: mas grande que cualquier siembra de estos casos. */
const all = 10;

function stock(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  lotId: LotId | null,
  quantity: number,
  locationId: LocationId | null = null,
): Stock {
  return new Stock({
    articleId: articleId.value,
    warehouseId: warehouseId.value,
    lotId: lotId?.value ?? null,
    locationId: locationId?.value ?? null,
    quantity,
    // La primera escritura de una identidad lleva la version uno: la ausencia cuenta como cero.
    version: 1,
  });
}

function key(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  lotId: LotId | null,
  locationId: LocationId | null = null,
): StockKey {
  return { articleId, warehouseId, lotId, locationId };
}

function page(limit: number, offset: number): PageQuery {
  return { limit, offset };
}

/** La clave de una existencia leida: es el cursor de la pagina siguiente. */
function keyOf(saved: Stock): StockKey {
  return {
    articleId: saved.articleId,
    warehouseId: saved.warehouseId,
    lotId: saved.lotId,
    locationId: saved.locationId,
  };
}

/** Lote y cantidad, sin almacen: los casos de la lectura por articulo con almacen ya fijan el par. */
function label(saved: Stock): string {
  return `${saved.lotId?.value ?? 'none'}:${saved.quantity.value}`;
}

function sortedLabels(stocks: readonly Stock[]): readonly string[] {
  return stocks.map(label).sort();
}

/** Articulo, almacen, lote, ubicacion y cantidad: el set exacto que devuelve un filtro. */
function describeArticleStocks(stocks: readonly Stock[]): readonly string[] {
  return stocks
    .map(
      (saved) =>
        `${saved.articleId.value}|${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.locationId?.value ?? 'none'}|${saved.quantity.value}`,
    )
    .sort();
}

/** La fila en el orden que declara el puerto: almacen, lote y ubicacion, con los nulos primero. */
function orderOf(saved: Stock): string {
  return `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.locationId?.value ?? 'none'}`;
}

/** La secuencia tal como llega, sin ordenar: el contrato promete ese orden. */
function sequenceOf(stocks: readonly Stock[]): string {
  return stocks.map(orderOf).join(',');
}

/** La identidad de cada fila con su cantidad: una fila repetida o salteada cambia el conjunto. */
function identitiesOf(stocks: readonly Stock[]): readonly string[] {
  return stocks.map((saved) => `${orderOf(saved)}|${saved.quantity.value}`);
}

/**
 * El articulo de la caminata: las cuatro combinaciones de lote y ubicacion —sin lote y sin ubicar,
 * sin lote y ubicada, con lote y sin ubicar, con lote y ubicada— en dos almacenes, asi que el cursor
 * tiene que cruzar los nulos en el medio de la secuencia y no solo al principio.
 */
function walkSample(): readonly Stock[] {
  return [
    stock(article, second, lot, 23, otherLocation),
    stock(article, first, lot, 11),
    stock(article, second, null, 19),
    stock(article, first, null, 5),
    stock(article, first, lot, 13, location),
    stock(article, second, lot, 17, location),
    stock(article, first, null, 7, otherLocation),
    stock(article, second, null, 29, location),
  ];
}

/**
 * Recorre el articulo con el cursor en paginas de `limit`, copiando la clave de la ultima fila que
 * recibe como cursor de la proxima, y corta con la primera pagina incompleta. El techo de paginas es
 * del caso: un lector que nunca avanza tiene que fallar la asercion, no colgar la suite.
 */
async function walkAfter(
  reader: StockReader,
  articleId: ArticleId,
  after: StockKey | null,
  limit: number,
  maxPages: number,
  filter?: StockFilter,
): Promise<readonly Stock[]> {
  const collected: Stock[] = [];
  let cursor = after;

  for (let pages = 0; pages < maxPages; pages += 1) {
    const current = await reader.findByArticleAfter(articleId, cursor, limit, filter);
    collected.push(...current);

    const last = current[current.length - 1];

    if (current.length < limit || last === undefined) {
      return collected;
    }

    cursor = keyOf(last);
  }

  return collected;
}

/**
 * Recorre el articulo por `offset`, saltando de pagina a pagina lo que ya leyo, y corta con la
 * primera pagina incompleta: el que pagina por `offset` no tiene cursor que copiar, solo el salto.
 */
async function walkOffset(
  reader: StockReader,
  articleId: ArticleId,
  limit: number,
  maxPages: number,
  filter?: StockFilter,
): Promise<readonly Stock[]> {
  const collected: Stock[] = [];

  for (let pages = 0; pages < maxPages; pages += 1) {
    const current = await reader.findByArticle(articleId, page(limit, pages * limit), filter);
    collected.push(...current);

    if (current.length < limit) {
      return collected;
    }
  }

  return collected;
}

export function stockReaderContract({
  createReader,
  seedStocks,
}: StockReaderContractFactory): void {
  const seed = async (reader: StockReader, stocks: readonly Stock[]): Promise<void> => {
    if (seedStocks !== undefined) {
      await seedStocks(reader, stocks);
      return;
    }

    // Un lector de solo lectura no siembra solo: sin el gancho no habria caso que correr.
    const saveMany = (reader as Partial<StockRepository>).saveMany;
    if (saveMany === undefined) {
      throw new Error('the stock reader writes nothing: pass seedStocks to seed it');
    }

    await saveMany.call(reader, stocks);
  };

  test('stock reader returns every stock of the pair, one per lot, including the one without lot', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(article, first, otherLot, 11),
    ]);

    const found = await reader.findByArticle(article, page(all, 0), { warehouseId: first });

    equal(found.length, 3);
    equal(
      sortedLabels(found).join('|'),
      ['none:5', `${lot.value}:7`, `${otherLot.value}:11`].sort().join('|'),
    );
  });

  test('stock reader keeps other articles and other warehouses out of the pair', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(otherArticle, first, lot, 11),
      stock(article, second, lot, 13),
    ]);

    const found = await reader.findByArticle(article, page(all, 0), { warehouseId: first });

    equal(found.length, 2);
    ok(
      found.every(
        (saved) =>
          saved.articleId.value === article.value && saved.warehouseId.value === first.value,
      ),
    );
  });

  test('stock reader returns an empty list for a pair that has nothing', async () => {
    const reader = await createReader();
    await seed(reader, [stock(article, first, null, 5)]);

    const nothing = await reader.findByArticle(article, page(all, 0), { warehouseId: unknown });
    const emptyArticle = await reader.findByArticle(otherArticle, page(all, 0), {
      warehouseId: first,
    });

    equal(nothing.length, 0);
    equal(emptyArticle.length, 0);
  });

  test('stock reader returns every warehouse of the article when no warehouse is asked', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(article, first, lot, 19, location),
      stock(article, second, lot, 11),
      stock(article, second, otherLot, 13),
      stock(otherArticle, second, lot, 17),
    ]);

    const found = await reader.findByArticle(article, page(all, 0));

    // Los dos almacenes del articulo con sus lotes, ubicaciones y cantidades, y el de al lado afuera.
    deepEqual(
      found
        .map(
          (saved) =>
            `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.locationId?.value ?? 'none'}|${saved.quantity.value}`,
        )
        .sort(),
      [
        `${first.value}|none|none|5`,
        `${first.value}|${lot.value}|none|7`,
        `${first.value}|${lot.value}|${location.value}|19`,
        `${second.value}|${lot.value}|none|11`,
        `${second.value}|${otherLot.value}|none|13`,
      ].sort(),
    );
  });

  test('stock reader answers an empty list for an article that has nothing in any warehouse', async () => {
    const reader = await createReader();
    await seed(reader, [stock(article, first, null, 5), stock(article, second, lot, 7)]);

    const nothing = await reader.findByArticle(otherArticle, page(all, 0));

    equal(nothing.length, 0);
  });

  test('stock reader lists at most the requested limit and skips the offset', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    const head = await reader.findByArticle(article, page(3, 0));
    const tail = await reader.findByArticle(article, page(3, 3));
    const rest = await reader.findByArticle(article, page(3, 6));

    // El salto es del que pide y el orden es el del contrato: la segunda pagina empieza donde termino
    // la primera, y con offset no hay cursor que copiar.
    equal(sequenceOf(head), 'WH-1|none|none,WH-1|none|LOC-2,WH-1|LOT-1|none');
    equal(sequenceOf(tail), 'WH-1|LOT-1|LOC-1,WH-2|none|none,WH-2|none|LOC-1');
    equal(sequenceOf(rest), 'WH-2|LOT-1|LOC-1,WH-2|LOT-1|LOC-2');
  });

  test('stock reader answers the same page twice for the same cursor', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(article, first, otherLot, 11),
      stock(otherArticle, first, lot, 13),
    ]);

    const answer = async () =>
      sequenceOf(await reader.findByArticleAfter(article, null, all, { warehouseId: first }));

    // El cursor corta el rango: la misma pagina no depende del plan ni de lo ya recorrido.
    equal(await answer(), await answer());
  });

  test('stock reader pages the article in warehouse, lot and location order with the nulls first', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    const allOfIt = await reader.findByArticleAfter(article, null, all);
    const two = await reader.findByArticleAfter(article, null, 2);

    // El orden es parte del contrato: el cursor de la pagina siguiente es la ultima fila devuelta.
    equal(
      sequenceOf(allOfIt),
      [
        'WH-1|none|none',
        'WH-1|none|LOC-2',
        'WH-1|LOT-1|none',
        'WH-1|LOT-1|LOC-1',
        'WH-2|none|none',
        'WH-2|none|LOC-1',
        'WH-2|LOT-1|LOC-1',
        'WH-2|LOT-1|LOC-2',
      ].join(','),
    );
    equal(sequenceOf(two), 'WH-1|none|none,WH-1|none|LOC-2');
  });

  test('stock reader walks the whole article from a null cursor, the nulls included, without repeating or skipping a stock', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    const allOfIt = await reader.findByArticleAfter(article, null, all);
    const streamed = await walkAfter(reader, article, null, 3, all);

    // Paginas consecutivas desde `null` componen la misma secuencia que una sola: la existencia sin
    // lote, la que no esta ubicada y las dos juntas cruzan el limite de pagina sin perderse.
    equal(sequenceOf(streamed), sequenceOf(allOfIt));
    equal(new Set(identitiesOf(streamed)).size, allOfIt.length);
    equal(
      [...identitiesOf(streamed)].sort().join('|'),
      [...identitiesOf(allOfIt)].sort().join('|'),
    );
  });

  test('stock reader pages exactly the stocks after the cursor, without repeats or gaps', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    const allOfIt = await reader.findByArticleAfter(article, null, all);
    const head = allOfIt[0];
    ok(head !== undefined);

    // Paginas de uno: el caso mas chico que puede repetir o saltear una posicion, y el que deja el
    // cursor justo sobre la fila sin lote y sin ubicar.
    const rest = await walkAfter(reader, article, keyOf(head), 1, all);

    equal(sequenceOf(rest), sequenceOf(allOfIt.slice(1)));
    equal(new Set(identitiesOf(rest)).size, rest.length);
    equal(rest.length, allOfIt.length - 1);
  });

  test('stock reader keeps the filter while it walks from a cursor', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    const inFirst = await reader.findByArticleAfter(article, null, all, { warehouseId: first });
    const streamed = await walkAfter(reader, article, null, 2, all, { warehouseId: first });

    // El filtro acota y el cursor continua adentro de lo acotado: misma secuencia, misma pagina.
    equal(sequenceOf(streamed), sequenceOf(inFirst));
    ok(streamed.every((saved) => saved.warehouseId.value === first.value));

    const located = await reader.findByArticleAfter(article, null, all, { locationId: location });
    const fromLocation = await walkAfter(reader, article, null, 1, all, { locationId: location });

    equal(sequenceOf(fromLocation), sequenceOf(located));
    ok(located.every((saved) => saved.locationId?.value === location.value));
  });

  test('stock reader walks the cursor and the offset pages into the same sequence', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    const whole = await reader.findByArticleAfter(article, null, all);
    const atOnce = await reader.findByArticle(article, page(all, 0));
    // Paginas de dos: con un limite mas grande los bordes caen siempre despues de una fila con lote y
    // ubicacion, y el salto de nulo a no nulo —que es donde un keyset mal armado pierde filas— no se
    // recorre nunca.
    const streamed = await walkAfter(reader, article, null, 2, all);
    const byOffset = await walkOffset(reader, article, 2, all);

    // Las dos formas de paginar tienen que dar la misma secuencia, y las dos tienen que dar la misma
    // lista que el articulo leido de una vez: si divergieran, quien recorre leeria un articulo distinto
    // segun el camino que eligio, y el contrato no diria cual es el articulo. La comparacion es sobre
    // la identidad y la cantidad, no solo sobre el orden.
    equal(sequenceOf(atOnce), sequenceOf(whole));
    equal(sequenceOf(streamed), sequenceOf(whole));
    equal(sequenceOf(byOffset), sequenceOf(whole));
    deepEqual([...identitiesOf(byOffset)].sort(), [...identitiesOf(whole)].sort());
  });

  test('stock reader answers an empty page after the last stock', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    const allOfIt = await reader.findByArticleAfter(article, null, all);
    const last = allOfIt[allOfIt.length - 1];
    ok(last !== undefined);

    const after = await reader.findByArticleAfter(article, keyOf(last), all);

    equal(after.length, 0);
  });

  test('stock reader refuses a cursor that does not exist instead of ending the reading', async () => {
    const reader = await createReader();
    await seed(reader, walkSample());

    // Un cursor que ordena despues de la ultima existencia del articulo deja la pagina vacia sin ser
    // el final: el que recorre el articulo se quedaria con media lista y sin senal de que le falta el
    // resto. Una pagina vacia se lee como el final, asi que el adaptador falla en vez de responderla.
    await rejects(() =>
      reader.findByArticleAfter(article, key(article, second, new LotId('LOT-ZZZ')), all),
    );
  });

  test('stock reader tells an empty article from a cursor that does not exist', async () => {
    const reader = await createReader();
    await seed(reader, [stock(article, first, null, 5)]);
    const stored = (await reader.findByArticleAfter(article, null, all))[0];
    ok(stored !== undefined);

    // El articulo sin existencias y cursor nulo es una lista vacia de verdad: no hay nada que comprobar.
    equal((await reader.findByArticleAfter(otherArticle, null, all)).length, 0);
    // La clave de una existencia de otro articulo no esta en esta secuencia, y responder vacio la cortaria.
    await rejects(() => reader.findByArticleAfter(otherArticle, keyOf(stored), all));
  });

  test('stock reader refuses a cursor whose key names another article', async () => {
    const reader = await createReader();

    // Los dos articulos guardan una existencia en el mismo almacen, asi que la clave de uno es un valor
    // legal del otro y aun asi no esta en esta secuencia. Comparar solo almacen, lote y ubicacion —que
    // es lo que hace el rango— la aceptaria, y la pagina arrancaria en el medio del articulo pedido.
    await seed(reader, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(otherArticle, first, null, 11),
    ]);

    await rejects(() => reader.findByArticleAfter(article, key(otherArticle, first, null), all));
  });

  test('stock reader refuses a cursor that sorts before the remaining stocks', async () => {
    const reader = await createReader();
    await seed(reader, [stock(article, first, lot, 7), stock(article, first, otherLot, 5)]);

    // `LOT-0` no existe y ordena antes de las dos: la comparacion por valor de fila devuelve las dos,
    // asi que una comprobacion que esperara una pagina vacia aceptaria el cursor invalido como posicion
    // y el que recorre se saltearia la primera.
    await rejects(() =>
      reader.findByArticleAfter(article, key(article, first, new LotId('LOT-0')), all),
    );
  });

  test('stock reader keeps two stocks of the same warehouse and lot apart by location', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, lot, 5, location),
      stock(article, first, lot, 7, otherLocation),
      stock(article, first, lot, 11),
    ]);

    const found = await reader.findByArticle(article, page(all, 0), { warehouseId: first });
    const located = await reader.findMany([
      key(article, first, lot, location),
      key(article, first, lot, otherLocation),
      key(article, first, lot, null),
    ]);

    equal(found.length, 3);
    equal(
      located
        .map((saved) => `${saved.locationId?.value ?? 'none'}:${saved.quantity.value}`)
        .sort()
        .join('|'),
      ['none:11', `${location.value}:5`, `${otherLocation.value}:7`].sort().join('|'),
    );
  });

  test('stock reader answers every stock of a location, whatever the article and lot', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, null, 5, location),
      stock(article, first, lot, 7, location),
      stock(otherArticle, first, otherLot, 13, location),
      stock(article, first, lot, 11, otherLocation),
      stock(article, first, lot, 17),
    ]);

    const found = await reader.findByLocation(location);
    const empty = await reader.findByLocation(new LocationId('LOC-3'));

    // La ubicacion agrupa articulos y lotes distintos, y no trae otra ubicacion ni la existencia sin ubicar.
    deepEqual(
      found
        .map(
          (saved) =>
            `${saved.articleId.value}|${saved.lotId?.value ?? 'none'}|${saved.quantity.value}`,
        )
        .sort(),
      [
        `${article.value}|none|5`,
        `${article.value}|${lot.value}|7`,
        `${otherArticle.value}|${otherLot.value}|13`,
      ].sort(),
    );
    equal(empty.length, 0);
  });

  test('stock reader narrows the article by location and by location together with a warehouse', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, lot, 5, location),
      stock(article, first, otherLot, 7, location),
      stock(article, first, lot, 11, otherLocation),
      stock(article, first, null, 13),
      stock(article, second, lot, 17),
      stock(otherArticle, first, otherLot, 19, location),
    ]);

    const warehouse = await reader.findByArticle(article, page(all, 0), { warehouseId: first });
    const located = await reader.findByArticle(article, page(all, 0), { locationId: location });
    const pair = await reader.findByArticle(article, page(all, 0), {
      warehouseId: first,
      locationId: location,
    });
    const elsewhere = await reader.findByArticle(article, page(all, 0), {
      warehouseId: second,
      locationId: location,
    });

    equal(warehouse.length, 4);
    // La ubicacion sola ya deja afuera la otra ubicacion, la existencia sin ubicar y el articulo de al lado.
    deepEqual(describeArticleStocks(located), [
      `${article.value}|${first.value}|${lot.value}|${location.value}|5`,
      `${article.value}|${first.value}|${otherLot.value}|${location.value}|7`,
    ]);
    // Con almacen y ubicacion acotan los dos: acota lo que la ubicacion sola traeria de otro almacen.
    deepEqual(describeArticleStocks(pair), describeArticleStocks(located));
    deepEqual(describeArticleStocks(elsewhere), []);
  });

  test('stock reader reads several pairs in one call and answers nothing for an empty list', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, null, 5),
      stock(article, second, lot, 7),
      stock(otherArticle, first, lot, 11),
    ]);

    const found = await reader.findByPairs([
      { articleId: article, warehouseId: first },
      { articleId: article, warehouseId: second },
    ]);
    const empty = await reader.findByPairs([]);

    // Los dos pares en una lectura, y el par de otro articulo afuera.
    deepEqual(
      found
        .map((saved) => `${saved.articleId.value}|${saved.warehouseId.value}|${saved.quantity.value}`)
        .sort(),
      [`${article.value}|${first.value}|5`, `${article.value}|${second.value}|7`].sort(),
    );
    equal(empty.length, 0);
  });

  test('stock reader answers whether a warehouse has any stock at all', async () => {
    const reader = await createReader();
    await seed(reader, [stock(article, first, null, 0)]);

    // Una existencia en cero sigue siendo un registro del almacen: bloquea su borrado.
    equal(await reader.existsInWarehouse(first), true);
    equal(await reader.existsInWarehouse(unknown), false);
  });

  test('stock reader returns only the stocks that exist', async () => {
    const reader = await createReader();
    await seed(reader, [stock(article, first, null, 5), stock(otherArticle, first, null, 7)]);

    const found = await reader.findMany([key(article, first, null), key(article, second, null)]);
    const missing = await reader.findMany([key(article, unknown, null)]);

    equal(found.length, 1);
    equal(found[0]?.warehouseId.value, first.value);
    equal(found[0]?.quantity.value, 5);
    equal(missing.length, 0);
  });
}
