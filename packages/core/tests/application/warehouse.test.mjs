import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PaginationError,
  Warehouse,
  WarehouseCommands,
  WarehouseError,
  WarehouseQueries,
} from '../../dist/index.js';

/**
 * Doble del repositorio partido como el puerto. Cuenta llamadas por metodo: eso fija que cada
 * operacion hace una sola peticion.
 */
function createStore(initial = []) {
  const items = new Map(initial.map((warehouse) => [warehouse.id.value, warehouse]));
  const calls = { findById: 0, list: 0, insert: 0, update: 0, delete: 0 };
  let asked = null;

  const reader = {
    findById: async (id) => {
      calls.findById += 1;
      return items.get(id.value) ?? null;
    },
    list: async (query) => {
      calls.list += 1;
      asked = query;
      return [...items.values()].slice(query.offset, query.offset + query.limit);
    },
  };

  const writer = {
    insert: async (warehouse) => {
      calls.insert += 1;
      const existing = items.get(warehouse.id.value);
      if (existing !== undefined) {
        return { status: 'idTaken', warehouse: existing };
      }
      items.set(warehouse.id.value, warehouse);
      return { status: 'inserted' };
    },
    update: async (warehouse) => {
      calls.update += 1;
      if (!items.has(warehouse.id.value)) {
        return false;
      }
      items.set(warehouse.id.value, warehouse);
      return true;
    },
    delete: async (id) => {
      calls.delete += 1;
      return items.delete(id.value);
    },
  };

  return {
    reader,
    writer,
    calls,
    get: (id) => items.get(id) ?? null,
    size: () => items.size,
    names: () => [...items.values()].map((warehouse) => warehouse.name),
    asked: () => asked,
  };
}

function warehouse(id, name) {
  return new Warehouse({ id, name });
}

test('creating a warehouse writes it once and never reads', async () => {
  const store = createStore();

  const result = await WarehouseCommands.create(store.writer, {
    id: ' WH-1 ',
    name: ' Central ',
  });

  assert.equal(result.status, 'created');
  assert.ok(result.warehouse instanceof Warehouse);
  assert.equal(result.warehouse.id.value, 'WH-1');
  assert.equal(result.warehouse.name, 'Central');
  assert.equal(store.get('WH-1').name, 'Central');
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 1, update: 0, delete: 0 });
});

test('creating a warehouse whose id is already taken returns the stored one', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  const result = await WarehouseCommands.create(store.writer, { id: 'WH-1', name: 'Norte' });

  assert.equal(result.status, 'idTaken');
  assert.equal(result.warehouse.name, 'Central');
  assert.equal(store.get('WH-1').name, 'Central');
  assert.equal(store.size(), 1);
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 1, update: 0, delete: 0 });
});

test('creating a warehouse with an invalid name is rejected before writing', async () => {
  const store = createStore();

  await assert.rejects(
    () => WarehouseCommands.create(store.writer, { id: 'WH-1', name: '   ' }),
    (error) =>
      error instanceof WarehouseError &&
      error.name === 'InvalidWarehouseNameError' &&
      error.message === 'warehouse name must be a non-empty string',
  );

  assert.equal(store.size(), 0);
  assert.equal(store.calls.insert, 0);
});

test('updating a warehouse keeps its identity and writes it once', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  const updated = await WarehouseCommands.update(store.writer, {
    id: 'WH-1',
    name: 'Central Sur',
  });

  assert.ok(updated instanceof Warehouse);
  assert.equal(updated.id.value, 'WH-1');
  assert.equal(updated.name, 'Central Sur');
  assert.equal(store.get('WH-1').name, 'Central Sur');
  assert.equal(store.size(), 1);
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 0, update: 1, delete: 0 });
});

test('updating an unknown warehouse reports absence and stores nothing', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  const updated = await WarehouseCommands.update(store.writer, { id: 'WH-9', name: 'Norte' });

  assert.equal(updated, null);
  assert.equal(store.size(), 1);
  assert.deepEqual(store.names(), ['Central']);
});

test('removing a warehouse deletes it once and reports whether it existed', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  const removed = await WarehouseCommands.remove(store.writer, 'WH-1');
  const again = await WarehouseCommands.remove(store.writer, 'WH-1');

  assert.equal(removed, true);
  assert.equal(again, false);
  assert.equal(store.size(), 0);
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 0, update: 0, delete: 2 });
});

test('removing a warehouse only reads the identity, never the repository', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  await WarehouseCommands.remove(store.writer, ' WH-1 ');

  assert.equal(store.get('WH-1'), null);
  assert.equal(store.calls.findById, 0);
});

test('reading a warehouse returns it, and an unknown id returns null', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  const found = await WarehouseQueries.get(store.reader, 'WH-1');
  const missing = await WarehouseQueries.get(store.reader, 'WH-9');

  assert.ok(found instanceof Warehouse);
  assert.equal(found.name, 'Central');
  assert.equal(missing, null);
  assert.equal(store.calls.findById, 2);
});

test('reading with an invalid id fails instead of reporting absence', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  await assert.rejects(
    () => WarehouseQueries.get(store.reader, '  '),
    (error) =>
      error instanceof WarehouseError &&
      error.name === 'InvalidWarehouseIdError' &&
      error.message === 'warehouse id must be a non-empty string',
  );

  assert.equal(store.calls.findById, 0);
});

test('listing returns a page and reports whether more warehouses remain', async () => {
  const store = createStore([
    warehouse('WH-1', 'Central'),
    warehouse('WH-2', 'Norte'),
    warehouse('WH-3', 'Sur'),
  ]);

  const first = await WarehouseQueries.list(store.reader, { limit: 2, offset: 0 });

  assert.deepEqual(
    first.items.map((item) => item.id.value),
    ['WH-1', 'WH-2'],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(store.asked(), { limit: 3, offset: 0 });

  const second = await WarehouseQueries.list(store.reader, { limit: 2, offset: 2 });

  assert.deepEqual(
    second.items.map((item) => item.id.value),
    ['WH-3'],
  );
  assert.equal(second.hasMore, false);
  assert.equal(store.calls.list, 2);
});

test('listing an empty inventory returns an empty page', async () => {
  const store = createStore();

  const page = await WarehouseQueries.list(store.reader, { limit: 10, offset: 0 });

  assert.deepEqual(page.items, []);
  assert.equal(page.hasMore, false);
});

test('listing with an out of range limit is rejected before querying', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  await assert.rejects(
    () => WarehouseQueries.list(store.reader, { limit: 101, offset: 0 }),
    (error) =>
      error instanceof PaginationError &&
      error.name === 'InvalidPageLimitError' &&
      error.message === 'limit must be an integer between 1 and 100',
  );

  assert.equal(store.asked(), null);
  assert.equal(store.calls.list, 0);
});

test('listing with an invalid offset is rejected before querying', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);

  await assert.rejects(
    () => WarehouseQueries.list(store.reader, { limit: 10, offset: -1 }),
    (error) =>
      error instanceof PaginationError &&
      error.name === 'InvalidPageOffsetError' &&
      error.message === 'offset must be a non-negative integer',
  );

  assert.equal(store.calls.list, 0);
});
