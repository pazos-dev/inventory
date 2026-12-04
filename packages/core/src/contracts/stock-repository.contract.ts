import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { StockRepository } from '../application/stock/index.js';
import { Stock } from '../domain/stock/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

export interface StockRepositoryContractFactory {
  readonly createRepository: () => StockRepository | Promise<StockRepository>;
  /**
   * Como deja el adaptador un lote ya escrito. Por defecto es `saveMany`; el adaptador que solo
   * materializa existencias a traves de un movimiento pasa aca su propio camino.
   */
  readonly seedMovement?: (
    repository: StockRepository,
    stocks: readonly Stock[],
  ) => Promise<void>;
}

const article = new ArticleId('ART-1');
const otherArticle = new ArticleId('ART-2');
const first = new WarehouseId('WH-1');
const second = new WarehouseId('WH-2');
const unknown = new WarehouseId('WH-3');

function stock(articleId: ArticleId, warehouseId: WarehouseId, quantity: number): Stock {
  return new Stock({
    articleId: articleId.value,
    warehouseId: warehouseId.value,
    quantity,
  });
}

function warehouses(stocks: readonly Stock[]): readonly string[] {
  return stocks.map((saved) => saved.warehouseId.value).sort();
}

export function stockRepositoryContract({
  createRepository,
  seedMovement,
}: StockRepositoryContractFactory): void {
  const seed = async (repository: StockRepository, stocks: readonly Stock[]): Promise<void> => {
    if (seedMovement === undefined) {
      await repository.saveMany(stocks);
      return;
    }

    await seedMovement(repository, stocks);
  };

  test('stock repository returns only the stocks that exist', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, 5), stock(otherArticle, first, 7)]);

    const found = await repository.findMany(article, [first, second]);
    const missing = await repository.findMany(article, [unknown]);

    equal(warehouses(found).join('|'), first.value);
    equal(found[0]?.quantity.value, 5);
    equal(missing.length, 0);
  });

  test('stock repository persists a whole batch', async () => {
    const repository = await createRepository();

    await repository.saveMany([stock(article, first, 5), stock(article, second, 3)]);
    const found = await repository.findMany(article, [first, second]);

    equal(warehouses(found).join('|'), [first.value, second.value].sort().join('|'));
  });

  test('stock repository returns a saved stock with the quantity it was saved with', async () => {
    const repository = await createRepository();
    const saved = stock(article, first, 11);

    await repository.saveMany([saved]);
    const found = await repository.findMany(article, [first]);

    ok(found[0] !== undefined);
    equal(found[0].articleId.value, article.value);
    equal(found[0].warehouseId.value, first.value);
    equal(found[0].quantity.value, saved.quantity.value);
  });
}
