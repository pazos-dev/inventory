import { deepEqual, equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { StockKey, StockRepository } from '../application/stock/index.js';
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

function stock(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  lotId: LotId | null,
  quantity: number,
): Stock {
  return new Stock({
    articleId: articleId.value,
    warehouseId: warehouseId.value,
    lotId: lotId?.value ?? null,
    quantity,
  });
}

function key(articleId: ArticleId, warehouseId: WarehouseId, lotId: LotId | null): StockKey {
  return { articleId, warehouseId, lotId };
}

function describeStocks(stocks: readonly Stock[]): readonly string[] {
  return stocks
    .map((saved) => `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}`)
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

    const pair = await repository.findByArticle(article, first);
    const everywhere = await repository.findByArticle(article);
    const nothing = await repository.findByArticle(otherArticle, first);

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
}
