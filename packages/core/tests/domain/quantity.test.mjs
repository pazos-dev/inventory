import assert from 'node:assert/strict';
import test from 'node:test';

import { DomainError, Quantity, QuantityError } from '../../dist/index.js';

test('a quantity is a non-negative integer', () => {
  const quantity = new Quantity(7);

  assert.equal(quantity.value, 7);
  assert.equal(quantity.isZero, false);
  assert.equal(new Quantity(0).isZero, true);
  assert.ok(Object.isFrozen(quantity));
});

test('quantities add and subtract by value', () => {
  assert.equal(new Quantity(7).add(new Quantity(3)).value, 10);
  assert.equal(new Quantity(7).subtract(new Quantity(3)).value, 4);
  assert.equal(new Quantity(7).subtract(new Quantity(7)).value, 0);
});

test('quantities compare by value and print as text', () => {
  assert.equal(new Quantity(7).equals(new Quantity(7)), true);
  assert.equal(new Quantity(7).equals(new Quantity(8)), false);
  assert.equal(new Quantity(7).toString(), '7');
});

test('a quantity rejects negatives, fractions and non numbers', () => {
  for (const value of [-1, 1.5, '7', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => new Quantity(value),
      (error) =>
        error instanceof QuantityError &&
        error instanceof DomainError &&
        error.name === 'InvalidQuantityError',
    );
  }
});

test('subtracting more than available is a quantity error, not a stock decision', () => {
  assert.throws(
    () => new Quantity(3).subtract(new Quantity(4)),
    (error) => error instanceof QuantityError && error.name === 'InvalidQuantityError',
  );
});
