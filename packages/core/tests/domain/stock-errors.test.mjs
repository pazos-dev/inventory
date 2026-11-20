import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DomainError,
  InsufficientStockError,
  Quantity,
  Stock,
  StockError,
} from '../../dist/index.js';

const dto = { articleId: 'ART-1', warehouseId: 'WH-1', quantity: 3 };

test('an insufficient stock error is also a stock and domain error', () => {
  let thrown;

  try {
    new Stock(dto).decrease(new Quantity(4));
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown instanceof InsufficientStockError);
  assert.ok(thrown instanceof StockError);
  assert.ok(thrown instanceof DomainError);
  assert.equal(thrown.name, 'InsufficientStockError');
  assert.match(thrown.message, /insufficient stock/i);
});

test('a decrease never leaves a negative balance', () => {
  const stock = new Stock(dto);

  assert.throws(
    () => stock.decrease(new Quantity(4)),
    (error) => error instanceof InsufficientStockError && /available 3/i.test(error.message),
  );
  assert.equal(stock.quantity.value, 3);
});
