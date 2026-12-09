import { equal } from 'node:assert/strict';
import test from 'node:test';

import type {
  StockMinimumKey,
  StockMinimumReader,
  StockMinimumWriter,
} from '../application/stock/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { StockMinimum } from '../domain/stock/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

export interface StockMinimumReaderContractFactory {
  readonly createReader: () => StockMinimumReader | Promise<StockMinimumReader>;
  /**
   * Como deja el adaptador un minimo ya escrito. Por defecto es el `save` del lector cuando tambien
   * escribe; el adaptador de solo lectura pasa aca su propio camino.
   */
  readonly seedMinimums?: (
    reader: StockMinimumReader,
    minimums: readonly StockMinimum[],
  ) => Promise<void>;
}

const article = new ArticleId('ART-1');
const otherArticle = new ArticleId('ART-2');
const first = new WarehouseId('WH-1');
const second = new WarehouseId('WH-2');
const unknown = new WarehouseId('WH-3');

function minimum(articleId: ArticleId, warehouseId: WarehouseId, value: number | null): StockMinimum {
  return new StockMinimum({
    articleId: articleId.value,
    warehouseId: warehouseId.value,
    minimum: value,
  });
}

/** Tres minimos de dos articulos y dos almacenes: los casos piden de mas para ver que falta. */
function sampleMinimums(): readonly StockMinimum[] {
  return [minimum(article, first, 5), minimum(article, second, 10), minimum(otherArticle, first, 7)];
}

function key(articleId: ArticleId, warehouseId: WarehouseId): StockMinimumKey {
  return { articleId, warehouseId };
}

function label(found: StockMinimum): string {
  return `${found.articleId.value}|${found.warehouseId.value}|${found.minimum?.value ?? 'none'}`;
}

function sortedLabels(minimums: readonly StockMinimum[]): readonly string[] {
  return minimums.map(label).sort();
}

export function stockMinimumReaderContract({
  createReader,
  seedMinimums,
}: StockMinimumReaderContractFactory): void {
  const seed = async (
    reader: StockMinimumReader,
    minimums: readonly StockMinimum[],
  ): Promise<void> => {
    if (seedMinimums !== undefined) {
      await seedMinimums(reader, minimums);
      return;
    }

    // Un lector de solo lectura no siembra solo: sin el gancho no habria caso que correr.
    const save = (reader as Partial<StockMinimumWriter>).save;
    if (save === undefined) {
      throw new Error('the minimum reader writes nothing: pass seedMinimums to seed it');
    }

    for (const item of minimums) {
      await save.call(reader, item);
    }
  };

  test('stock minimum reader returns only the minimums that exist', async () => {
    const reader = await createReader();
    await seed(reader, sampleMinimums());

    const found = await reader.findMany([
      key(article, first),
      key(article, second),
      key(otherArticle, unknown),
    ]);

    equal(found.length, 2);
    equal(
      sortedLabels(found).join('|'),
      sortedLabels([minimum(article, first, 5), minimum(article, second, 10)]).join('|'),
    );
  });

  test('stock minimum reader answers nothing for a pair without minimum', async () => {
    const reader = await createReader();
    await seed(reader, sampleMinimums());

    const missing = await reader.findMany([key(otherArticle, unknown)]);
    const nothing = await reader.findMany([]);

    equal(missing.length, 0);
    equal(nothing.length, 0);
  });

  test('stock minimum reader answers the same set twice for the same keys', async () => {
    const reader = await createReader();
    await seed(reader, sampleMinimums());
    const keys: readonly StockMinimumKey[] = [key(article, first), key(otherArticle, first)];

    // Ordenado a proposito: el puerto no promete orden, promete que la misma consulta devuelve lo mismo.
    const once = sortedLabels(await reader.findMany(keys));
    const twice = sortedLabels(await reader.findMany(keys));

    equal(once.length, 2);
    equal(once.join('|'), twice.join('|'));
  });
}
