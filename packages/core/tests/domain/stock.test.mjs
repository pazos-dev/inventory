import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  ArticleIdError,
  Quantity,
  Stock,
  WarehouseError,
  WarehouseId,
} from '../../dist/index.js';

const dto = { articleId: 'ART-1', warehouseId: ' WH-1 ', quantity: 10 };

test('a stock is an object built from its dto', () => {
  const stock = new Stock(dto);

  assert.ok(stock instanceof Stock);
  assert.ok(stock.articleId instanceof ArticleId);
  assert.ok(stock.warehouseId instanceof WarehouseId);
  assert.ok(stock.quantity instanceof Quantity);
  assert.equal(stock.articleId.value, 'ART-1');
  assert.equal(stock.warehouseId.value, 'WH-1');
  assert.equal(stock.quantity.value, 10);
  assert.equal(stock.isEmpty, false);
  assert.ok(Object.isFrozen(stock));
});

test('a stock does not carry the update timestamp: persistence owns it', () => {
  const stock = new Stock(dto);

  assert.equal('updatedAt' in stock, false);
});

test('a stock identifies one article inside one warehouse', () => {
  const stock = new Stock(dto);

  assert.equal(stock.equals(new Stock({ ...dto, quantity: 3 })), true);
  assert.equal(stock.equals(new Stock({ ...dto, warehouseId: 'WH-2' })), false);
  assert.equal(stock.equals(new Stock({ ...dto, articleId: 'ART-2' })), false);
});

test('increasing a stock takes only the quantity', () => {
  const stock = new Stock(dto);
  const increased = stock.increase(new Quantity(5));

  assert.equal(increased.quantity.value, 15);
  assert.equal(stock.quantity.value, 10);
  assert.notEqual(increased, stock);
  assert.ok(Object.isFrozen(increased));
});

test('decreasing a stock takes only the quantity and can reach zero', () => {
  const stock = new Stock(dto);

  assert.equal(stock.decrease(new Quantity(4)).quantity.value, 6);
  assert.equal(stock.decrease(new Quantity(10)).isEmpty, true);
});

test('a zero stock is born at zero with the identity of its arguments', () => {
  const stock = Stock.zero(new ArticleId(' ART-1 '), new WarehouseId(' WH-2 '));

  assert.ok(stock instanceof Stock);
  assert.equal(stock.articleId.value, 'ART-1');
  assert.equal(stock.warehouseId.value, 'WH-2');
  assert.equal(stock.quantity.value, 0);
  assert.equal(stock.isEmpty, true);
  assert.ok(Object.isFrozen(stock));
  assert.equal(stock.equals(new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 0 })), true);
});

test('a zero stock grows and shrinks like any other stock', () => {
  const stock = Stock.zero(new ArticleId('ART-1'), new WarehouseId('WH-2'));

  assert.equal(stock.increase(new Quantity(7)).quantity.value, 7);
  assert.equal(stock.decrease(new Quantity(0)).isEmpty, true);
  assert.equal(stock.quantity.value, 0);
});

test('a stock rejects an invalid article identity', () => {
  assert.throws(
    () => new Stock({ ...dto, articleId: '  ' }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
});

test('a stock rejects an invalid warehouse identity', () => {
  assert.throws(
    () => new Stock({ ...dto, warehouseId: '' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});
