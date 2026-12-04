import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  ArticleIdError,
  Movement,
  MovementError,
  MovementId,
  Quantity,
  WarehouseError,
  WarehouseId,
} from '../../dist/index.js';

const occurredAt = new Date('2026-01-15T10:00:00.000Z');
const entering = {
  id: 'MOV-1',
  articleId: 'ART-1',
  originWarehouseId: null,
  destinationWarehouseId: ' WH-2 ',
  quantity: 10,
  occurredAt,
};

test('a movement is an object built from its dto', () => {
  const movement = new Movement(entering);

  assert.ok(movement instanceof Movement);
  assert.ok(movement.id instanceof MovementId);
  assert.ok(movement.articleId instanceof ArticleId);
  assert.ok(movement.destination instanceof WarehouseId);
  assert.ok(movement.quantity instanceof Quantity);
  assert.equal(movement.id.value, 'MOV-1');
  assert.equal(movement.articleId.value, 'ART-1');
  assert.equal(movement.origin, null);
  assert.equal(movement.destination.value, 'WH-2');
  assert.equal(movement.kind, 'inbound');
  assert.equal(movement.quantity.value, 10);
  assert.equal(movement.occurredAt, occurredAt);
  assert.ok(Object.isFrozen(movement));
});

test('the kind is deduced from the warehouses, not declared', () => {
  assert.equal(new Movement(entering).kind, 'inbound');
  assert.equal(
    new Movement({ ...entering, originWarehouseId: 'WH-1', destinationWarehouseId: null }).kind,
    'outbound',
  );
  assert.equal(
    new Movement({ ...entering, originWarehouseId: 'WH-1', destinationWarehouseId: 'WH-2' }).kind,
    'transfer',
  );
});

test('an inbound movement affects only the destination, as an increase', () => {
  const { effects } = new Movement(entering);

  assert.equal(effects.length, 1);
  assert.ok(effects[0].warehouseId instanceof WarehouseId);
  assert.equal(effects[0].warehouseId.value, 'WH-2');
  assert.equal(effects[0].direction, 'in');
  assert.ok(Object.isFrozen(effects));
});

test('an effect cannot be changed once the movement is built', () => {
  const { effects } = new Movement(entering);

  assert.ok(Object.isFrozen(effects[0]));
  assert.throws(() => {
    effects[0].direction = 'out';
  }, TypeError);
});

test('an outbound movement affects only the origin, as a decrease', () => {
  const { effects } = new Movement({
    ...entering,
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
  });

  assert.deepEqual(
    effects.map((effect) => [effect.warehouseId.value, effect.direction]),
    [['WH-1', 'out']],
  );
});

test('a transfer leaves the origin before entering the destination', () => {
  const { effects } = new Movement({
    ...entering,
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
  });

  assert.deepEqual(
    effects.map((effect) => [effect.warehouseId.value, effect.direction]),
    [
      ['WH-1', 'out'],
      ['WH-2', 'in'],
    ],
  );
});

test('an explicit kind sent in the dto is ignored', () => {
  const movement = new Movement({ ...entering, kind: 'outbound' });

  assert.equal(movement.kind, 'inbound');
});

test('a movement needs at least one warehouse', () => {
  assert.throws(
    () => new Movement({ ...entering, originWarehouseId: null, destinationWarehouseId: null }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementWarehousesError',
  );
});

test('a transfer to the same warehouse moves nothing', () => {
  assert.throws(
    () => new Movement({ ...entering, originWarehouseId: 'WH-1', destinationWarehouseId: ' WH-1 ' }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementSelfTransferError',
  );
});

test('the quantity is always positive and belongs to the movement', () => {
  assert.equal(new Movement({ ...entering, quantity: 1 }).quantity.value, 1);

  for (const quantity of [0, -1, 1.5, '10', null, Number.NaN]) {
    assert.throws(
      () => new Movement({ ...entering, quantity }),
      (error) => error instanceof MovementError && error.name === 'InvalidMovementQuantityError',
    );
  }
});

test('the occurred date is the business date and is not replaced', () => {
  const stored = new Date('2020-03-01T00:00:00.000Z');
  const movement = new Movement({ ...entering, occurredAt: stored });

  assert.equal(movement.occurredAt.getTime(), stored.getTime());
  assert.notEqual(movement.occurredAt.getTime(), Date.now());
  assert.throws(
    () => new Movement({ ...entering, occurredAt: new Date('not a date') }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementOccurredAtError',
  );
  assert.throws(
    () => new Movement({ ...entering, occurredAt: '2026-01-15' }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementOccurredAtError',
  );
});

test('a movement rejects invalid identities', () => {
  assert.throws(
    () => new Movement({ ...entering, id: ' ' }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementIdError',
  );
  assert.throws(
    () => new Movement({ ...entering, articleId: '' }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
  assert.throws(
    () => new Movement({ ...entering, destinationWarehouseId: '  ' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('two movements with the same identity are equal', () => {
  const movement = new Movement(entering);

  assert.equal(movement.equals(new Movement({ ...entering, quantity: 3 })), true);
  assert.equal(movement.equals(new Movement({ ...entering, id: 'MOV-2' })), false);
});
