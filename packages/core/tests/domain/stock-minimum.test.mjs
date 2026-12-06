import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  DomainError,
  Quantity,
  StockError,
  StockMinimum,
  WarehouseId,
} from '../../dist/index.js';

const dto = { articleId: ' ART-1 ', warehouseId: ' WH-1 ', minimum: 5 };

test('a stock minimum is an object built from its dto', () => {
  const minimum = new StockMinimum(dto);

  assert.ok(minimum instanceof StockMinimum);
  assert.ok(minimum.articleId instanceof ArticleId);
  assert.ok(minimum.warehouseId instanceof WarehouseId);
  assert.ok(minimum.minimum instanceof Quantity);
  assert.equal(minimum.articleId.value, 'ART-1');
  assert.equal(minimum.warehouseId.value, 'WH-1');
  assert.equal(minimum.minimum.value, 5);
  assert.ok(Object.isFrozen(minimum));
});

test('a zero minimum is the same as no minimum', () => {
  const zero = new StockMinimum({ ...dto, minimum: 0 });
  const nothing = new StockMinimum({ ...dto, minimum: null });

  assert.equal(zero.minimum, null);
  assert.equal(nothing.minimum, null);
  assert.ok(Object.isFrozen(zero));
});

test('a stock minimum rejects a negative, fractional or NaN minimum', () => {
  for (const minimum of [-1, 1.5, Number.NaN]) {
    assert.throws(
      () => new StockMinimum({ ...dto, minimum }),
      (error) =>
        error instanceof StockError &&
        error instanceof DomainError &&
        error.name === 'InvalidStockMinimumError' &&
        error.message === 'stock minimum must be a non-negative safe integer',
    );
  }
});

test('a stock minimum identifies one article inside one warehouse', () => {
  const minimum = new StockMinimum(dto);

  // La cantidad no es identidad: dos minimos del mismo par son el mismo minimo.
  assert.equal(minimum.equals(new StockMinimum({ ...dto, minimum: 9 })), true);
  assert.equal(minimum.equals(new StockMinimum({ ...dto, minimum: null })), true);
  assert.equal(minimum.equals(new StockMinimum({ ...dto, articleId: 'ART-2' })), false);
  assert.equal(minimum.equals(new StockMinimum({ ...dto, warehouseId: 'WH-2' })), false);
});

test('a stock minimum rejects an invalid identity', () => {
  assert.throws(
    () => new StockMinimum({ ...dto, articleId: '  ' }),
    (error) => error.name === 'InvalidArticleIdError',
  );
  assert.throws(
    () => new StockMinimum({ ...dto, warehouseId: '' }),
    (error) => error.name === 'InvalidWarehouseIdError',
  );
});
