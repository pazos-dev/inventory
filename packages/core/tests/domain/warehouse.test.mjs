import assert from 'node:assert/strict';
import test from 'node:test';

import { Warehouse, WarehouseError, WarehouseId } from '../../dist/index.js';

const dto = { id: ' WH-1 ', name: '  Deposito central  ' };

test('a warehouse is an object built from its dto', () => {
  const warehouse = new Warehouse(dto);

  assert.ok(warehouse instanceof Warehouse);
  assert.ok(warehouse.id instanceof WarehouseId);
  assert.equal(warehouse.id.value, 'WH-1');
  assert.equal(warehouse.name, 'Deposito central');
});

test('a warehouse and its identity are frozen', () => {
  const warehouse = new Warehouse(dto);

  assert.ok(Object.isFrozen(warehouse));
  assert.ok(Object.isFrozen(warehouse.id));
  assert.throws(() => {
    warehouse.name = 'Otro deposito';
  }, TypeError);
});

test('two warehouses with the same identity are equal', () => {
  const warehouse = new Warehouse(dto);

  assert.equal(warehouse.equals(new Warehouse({ ...dto, name: 'Sucursal norte' })), true);
  assert.equal(warehouse.equals(new Warehouse({ ...dto, id: 'WH-2' })), false);
});

test('a warehouse rejects an invalid name with the name error', () => {
  assert.throws(
    () => new Warehouse({ ...dto, name: '   ' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseNameError',
  );
});

test('a warehouse rejects an invalid identity with the id error', () => {
  assert.throws(
    () => new Warehouse({ ...dto, id: ' ' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('a warehouse rejects a dto without its required text', () => {
  assert.throws(
    () => new Warehouse({ id: 'WH-1' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseNameError',
  );
});

test('a warehouse id compares by value and prints as text', () => {
  const id = new WarehouseId(' WH-1 ');

  assert.equal(id.value, 'WH-1');
  assert.equal(id.equals(new WarehouseId('WH-1')), true);
  assert.equal(id.equals(new WarehouseId('WH-2')), false);
  assert.equal(id.toString(), 'WH-1');
});
