import assert from 'node:assert/strict';
import test from 'node:test';

import { DomainError, Movement, MovementError } from '../../dist/index.js';

const entering = {
  id: 'MOV-1',
  articleId: 'ART-1',
  originWarehouseId: null,
  destinationWarehouseId: 'WH-2',
  quantity: 1,
  occurredAt: new Date('2026-01-15T10:00:00.000Z'),
  reason: 'purchase',
};

test('a movement error is also a domain error', () => {
  let thrown;

  try {
    new Movement({ ...entering, quantity: 0 });
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown instanceof MovementError);
  assert.ok(thrown instanceof DomainError);
  assert.ok(thrown instanceof Error);
  assert.equal(thrown.name, 'InvalidMovementQuantityError');
});

test('catching the movement error covers every case of the aggregate', () => {
  for (const dto of [
    { ...entering, quantity: 0 },
    { ...entering, occurredAt: new Date('nope') },
    { ...entering, id: '' },
    { ...entering, originWarehouseId: null, destinationWarehouseId: null },
    { ...entering, reason: 'adjustment', originWarehouseId: 'WH-2' },
    { ...entering, reason: 'gift' },
    { ...entering, reason: 'sale' },
  ]) {
    assert.throws(
      () => new Movement(dto),
      (error) => error instanceof MovementError && error.message.length > 0,
    );
  }
});
