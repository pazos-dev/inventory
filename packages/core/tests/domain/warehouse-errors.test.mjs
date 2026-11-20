import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DomainError,
  InvalidWarehouseNameError,
  Warehouse,
  WarehouseError,
} from '../../dist/index.js';

const dto = { id: 'WH-1', name: 'Deposito central' };

test('a warehouse error is also a domain error', () => {
  let thrown;

  try {
    new Warehouse({ ...dto, name: '' });
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown instanceof InvalidWarehouseNameError);
  assert.ok(thrown instanceof WarehouseError);
  assert.ok(thrown instanceof DomainError);
  assert.ok(thrown instanceof Error);
});

test('a warehouse error is not an article error', () => {
  assert.throws(
    () => new Warehouse({ ...dto, name: ' ' }),
    (error) => error.name === 'InvalidWarehouseNameError' && !/Article/.test(error.name),
  );

  assert.equal(new WarehouseError('x').name, 'WarehouseError');
});

test('catching the domain error catches the warehouse error', () => {
  assert.throws(
    () => new Warehouse({ ...dto, name: '  ' }),
    (error) => error instanceof DomainError && /name/.test(error.message),
  );
});
