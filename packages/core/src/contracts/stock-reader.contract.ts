import { deepEqual, equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { StockKey, StockReader, StockRepository } from '../application/stock/index.js';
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

/** Lote y cantidad, sin almacen: los casos de `findByArticle` con almacen ya fijan el par. */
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

    const found = await reader.findByArticle(article, { warehouseId: first });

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

    const found = await reader.findByArticle(article, { warehouseId: first });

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

    const nothing = await reader.findByArticle(article, { warehouseId: unknown });
    const emptyArticle = await reader.findByArticle(otherArticle, { warehouseId: first });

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

    const found = await reader.findByArticle(article);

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

    const nothing = await reader.findByArticle(otherArticle);

    equal(nothing.length, 0);
  });

  test('stock reader answers the same set twice for the same pair', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(article, first, otherLot, 11),
      stock(otherArticle, first, lot, 13),
    ]);

    // Ordenado a proposito: el puerto no promete orden, promete que la misma consulta devuelve lo mismo.
    const ordered = async () =>
      (await reader.findByArticle(article, { warehouseId: first })).map(label).sort().join('|');

    equal(await ordered(), await ordered());
  });

  test('stock reader keeps two stocks of the same warehouse and lot apart by location', async () => {
    const reader = await createReader();
    await seed(reader, [
      stock(article, first, lot, 5, location),
      stock(article, first, lot, 7, otherLocation),
      stock(article, first, lot, 11),
    ]);

    const found = await reader.findByArticle(article, { warehouseId: first });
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

    const warehouse = await reader.findByArticle(article, { warehouseId: first });
    const located = await reader.findByArticle(article, { locationId: location });
    const pair = await reader.findByArticle(article, { warehouseId: first, locationId: location });
    const elsewhere = await reader.findByArticle(article, {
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

