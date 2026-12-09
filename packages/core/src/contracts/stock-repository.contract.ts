import { deepEqual, equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { StockKey, StockRepository } from '../application/stock/index.js';
import { LocationId } from '../domain/location/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { LotId, Stock } from '../domain/stock/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

export interface StockRepositoryContractFactory {
  readonly createRepository: () => StockRepository | Promise<StockRepository>;
  /**
   * Como deja el adaptador un lote ya escrito. Por defecto es `saveMany`; el adaptador que solo
   * materializa existencias a traves de un movimiento pasa aca su propio camino.
   */
  readonly seedStocks?: (
    repository: StockRepository,
    stocks: readonly Stock[],
  ) => Promise<void>;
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

function describeLocatedStocks(stocks: readonly Stock[]): readonly string[] {
  return stocks
    .map(
      (saved) =>
        `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.locationId?.value ?? 'none'}|${saved.quantity.value}`,
    )
    .sort();
}

function describeStocks(stocks: readonly Stock[]): readonly string[] {
  return stocks
    .map((saved) => `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}`)
    .sort();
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

export function stockRepositoryContract({
  createRepository,
  seedStocks,
}: StockRepositoryContractFactory): void {
  const seed = async (repository: StockRepository, stocks: readonly Stock[]): Promise<void> => {
    if (seedStocks === undefined) {
      await repository.saveMany(stocks);
      return;
    }

    await seedStocks(repository, stocks);
  };

  test('stock repository returns only the stocks that exist', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, null, 5), stock(otherArticle, first, null, 7)]);

    const found = await repository.findMany([key(article, first, null), key(article, second, null)]);
    const missing = await repository.findMany([key(article, unknown, null)]);

    equal(found.length, 1);
    equal(found[0]?.warehouseId.value, first.value);
    equal(found[0]?.quantity.value, 5);
    equal(missing.length, 0);
  });

  test('stock repository reads the article across warehouses and answers nothing for what it lacks', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, null, 5),
      stock(article, second, lot, 7),
      stock(otherArticle, second, null, 11),
    ]);

    const pair = await repository.findByArticle(article, { warehouseId: first });
    const everywhere = await repository.findByArticle(article);
    const nothing = await repository.findByArticle(otherArticle, { warehouseId: first });

    equal(pair.length, 1);
    equal(pair[0]?.warehouseId.value, first.value);
    // Sin almacen la lectura cruza los dos del articulo y no trae el de al lado: set exacto.
    deepEqual(
      everywhere
        .map(
          (saved) =>
            `${saved.articleId.value}|${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.quantity.value}`,
        )
        .sort(),
      [
        `${article.value}|${first.value}|none|5`,
        `${article.value}|${second.value}|${lot.value}|7`,
      ].sort(),
    );
    equal(nothing.length, 0);
  });

  test('stock repository keeps the stocks of different lots apart', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(article, first, otherLot, 11),
    ]);

    const found = await repository.findMany([
      key(article, first, null),
      key(article, first, lot),
      key(article, first, otherLot),
    ]);

    equal(found.length, 3);
    equal(
      found
        .map((saved) => `${saved.lotId?.value ?? 'none'}:${saved.quantity.value}`)
        .sort()
        .join('|'),
      ['none:5', `${lot.value}:7`, `${otherLot.value}:11`].sort().join('|'),
    );

    const withoutLot = await repository.findMany([key(article, first, null)]);

    equal(withoutLot.length, 1);
    equal(withoutLot[0]?.lotId, null);
    equal(withoutLot[0]?.quantity.value, 5);
  });

  test('stock repository keeps two stocks of the same pair apart by location', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, first, lot, 7, otherLocation),
      stock(article, first, lot, 11),
    ]);

    const found = await repository.findMany([
      key(article, first, lot, location),
      key(article, first, lot, otherLocation),
      key(article, first, lot, null),
    ]);

    // Misma pareja: solo la ubicacion los distingue, y la que no esta ubicada es otra clave.
    equal(found.length, 3);
    deepEqual(
      describeLocatedStocks(found),
      [
        `${first.value}|${lot.value}|none|11`,
        `${first.value}|${lot.value}|${location.value}|5`,
        `${first.value}|${lot.value}|${otherLocation.value}|7`,
      ].sort(),
    );
  });

  test('stock repository reads the located stocks of a warehouse and keeps the other warehouses out', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, second, lot, 7, location),
      stock(otherArticle, first, lot, 9, location),
    ]);

    const pair = await repository.findByArticle(article, { warehouseId: first });
    const everywhere = await repository.findByArticle(article);

    equal(pair.length, 1);
    equal(pair[0]?.warehouseId.value, first.value);
    equal(pair[0]?.locationId?.value, location.value);
    deepEqual(describeLocatedStocks(everywhere), [
      `${first.value}|${lot.value}|${location.value}|5`,
      `${second.value}|${lot.value}|${location.value}|7`,
    ]);
  });

  test('stock repository narrows the article by location and by location together with a warehouse', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, first, otherLot, 7, location),
      stock(article, first, lot, 11, otherLocation),
      stock(article, first, null, 13),
      stock(article, second, lot, 17),
      stock(otherArticle, first, otherLot, 19, location),
    ]);

    const warehouse = await repository.findByArticle(article, { warehouseId: first });
    const located = await repository.findByArticle(article, { locationId: location });
    const pair = await repository.findByArticle(article, {
      warehouseId: first,
      locationId: location,
    });
    const elsewhere = await repository.findByArticle(article, {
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

  test('stock repository returns nothing for a lot that does not exist', async () => {
    const repository = await createRepository();
    const missingLot = new LotId('LOT-3');
    await seed(repository, [stock(article, first, lot, 7), stock(article, first, otherLot, 11)]);

    // Ni el lote de al lado ni el stock sin lote: la clave ausente no es ninguna de las dos.
    const missing = await repository.findMany([key(article, first, missingLot)]);
    const withoutLot = await repository.findMany([key(article, first, null)]);

    equal(missing.length, 0);
    equal(withoutLot.length, 0);
  });

  test('stock repository replaces the stored stocks with the whole batch it is given', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, null, 5), stock(article, second, null, 7)]);

    // Dos identidades distintas: otro almacen y otro lote. El lote de un lado no puede tapar al del otro.
    await repository.replaceAll([
      stock(article, first, lot, 11),
      stock(article, second, otherLot, 13),
    ]);
    const kept = await repository.findMany([
      key(article, first, null),
      key(article, second, null),
      key(article, first, lot),
      key(article, second, otherLot),
    ]);

    // Lo que no estaba en el lote deja de existir y cada identidad del lote sobrevive entera.
    equal(
      kept
        .map(
          (saved) =>
            `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.quantity.value}`,
        )
        .sort()
        .join('|'),
      [`${first.value}|${lot.value}|11`, `${second.value}|${otherLot.value}|13`].sort().join('|'),
    );
  });

  test('stock repository replaces located stocks by the whole identity', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, first, lot, 7),
    ]);

    // La ubicacion es identidad: el lote nuevo no puede tapar la existencia sin ubicar ni la ubicada.
    await repository.replaceAll([stock(article, first, lot, 13, otherLocation)]);
    const kept = await repository.findMany([
      key(article, first, lot, location),
      key(article, first, lot, null),
      key(article, first, lot, otherLocation),
    ]);

    equal(kept.length, 1);
    equal(kept[0]?.locationId?.value, otherLocation.value);
    equal(kept[0]?.quantity.value, 13);
  });

  test('stock repository empties the store when it replaces with nothing', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, null, 5)]);

    await repository.replaceAll([]);
    const found = await repository.findMany([key(article, first, null)]);

    equal(found.length, 0);
  });

  test('stock repository persists a whole batch', async () => {
    const repository = await createRepository();

    await repository.saveMany([stock(article, first, null, 5), stock(article, second, lot, 3)]);
    const found = await repository.findMany([key(article, first, null), key(article, second, lot)]);

    equal(
      describeStocks(found).join('|'),
      [`${first.value}|none`, `${second.value}|${lot.value}`].sort().join('|'),
    );
  });

  test('stock repository returns a saved stock with the identity and quantity it was saved with', async () => {
    const repository = await createRepository();
    const saved = stock(article, first, lot, 11);

    await repository.saveMany([saved]);
    const found = await repository.findMany([key(article, first, lot)]);

    ok(found[0] !== undefined);
    equal(found[0].articleId.value, article.value);
    equal(found[0].warehouseId.value, first.value);
    equal(found[0].lotId?.value, lot.value);
    equal(found[0].quantity.value, saved.quantity.value);
  });

  test('stock repository locks a pair whose stock exists and one whose stock does not, and still writes what it receives', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, null, 5)]);

    // El bloqueo tiene que valer tambien para la identidad que todavia no existe: el de fila no
    // bloquea nada cuando la fila no esta, y dos registros creando la misma identidad nueva se
    // cruzarian igual. Despues de bloquear, la escritura sigue siendo la que se le dio.
    await repository.lockByPairs([
      { articleId: article, warehouseId: first },
      { articleId: article, warehouseId: second },
    ]);
    await repository.saveMany([stock(article, first, null, 9), stock(article, second, lot, 3)]);

    deepEqual(describeArticleStocks(await repository.findByArticle(article)), [
      `${article.value}|${first.value}|none|none|9`,
      `${article.value}|${second.value}|${lot.value}|none|3`,
    ]);
  });
}
