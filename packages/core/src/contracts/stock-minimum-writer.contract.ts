import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type {
  StockMinimumKey,
  StockMinimumReader,
  StockMinimumWriter,
} from '../application/stock/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { StockMinimum } from '../domain/stock/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

/** Escritor y lector sobre el mismo guardado: lo que `save` deja es lo que la lectura encuentra. */
export interface StockMinimumWriterHarness {
  readonly writer: StockMinimumWriter;
  readonly reader: StockMinimumReader;
}

/** Un arnes nuevo y vacio por caso: los casos no comparten estado. */
export interface StockMinimumWriterContractFactory {
  readonly createHarness: () => StockMinimumWriterHarness | Promise<StockMinimumWriterHarness>;
}

const article = new ArticleId('ART-1');
const first = new WarehouseId('WH-1');

function minimum(value: number): StockMinimum {
  return new StockMinimum({
    articleId: article.value,
    warehouseId: first.value,
    minimum: value,
  });
}

function key(): StockMinimumKey {
  return { articleId: article, warehouseId: first };
}

export function stockMinimumWriterContract({
  createHarness,
}: StockMinimumWriterContractFactory): void {
  test('stock minimum writer saves a minimum that the reader finds', async () => {
    const { writer, reader } = await createHarness();

    await writer.save(minimum(5));
    const found = await reader.findMany([key()]);

    equal(found.length, 1);
    equal(found[0]?.articleId.value, article.value);
    equal(found[0]?.warehouseId.value, first.value);
    equal(found[0]?.minimum?.value, 5);
  });

  test('stock minimum writer replaces the minimum of the same pair', async () => {
    const { writer, reader } = await createHarness();

    await writer.save(minimum(5));
    await writer.save(minimum(9));
    const found = await reader.findMany([key()]);

    // La clave es el par: el segundo `save` no agrega otro minimo, pisa el valor del que estaba.
    equal(found.length, 1);
    equal(found[0]?.minimum?.value, 9);
  });

  test('stock minimum writer removes a minimum and a second remove is not an error', async () => {
    const { writer } = await createHarness();
    await writer.save(minimum(5));

    await writer.remove(key());
    await writer.remove(key());
  });

  test('stock minimum writer leaves a removed minimum unreadable', async () => {
    const { writer, reader } = await createHarness();
    await writer.save(minimum(5));

    await writer.remove(key());
    const found = await reader.findMany([key()]);

    ok(found.length === 0);
  });
}
