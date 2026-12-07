import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PaginationError,
  Warehouse,
  WarehouseCommands,
  WarehouseError,
  WarehouseInUseError,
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

/**
 * Dobles de los lectores de existencias y de ubicaciones: el borrado del almacen pregunta a los dos
 * una vez, sea cual sea la respuesta, para poder nombrar todo lo que el almacen guarda.
 */
function createContents({ stocks = false, locations = false } = {}) {
  const calls = { stocks: 0, locations: 0 };
  const asked = [];

  return {
    stocks: {
      existsInWarehouse: async (warehouseId) => {
        calls.stocks += 1;
        asked.push(`stock:${warehouseId.value}`);
        return stocks;
      },
    },
    locations: {
      existsInWarehouse: async (warehouseId) => {
        calls.locations += 1;
        asked.push(`locations:${warehouseId.value}`);
        return locations;
      },
    },
    calls,
    asked: () => asked,
  };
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

test('removing a warehouse that holds nothing deletes it once and reports whether it existed', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);
  const contents = createContents();

  const removed = await WarehouseCommands.remove(
    contents.stocks,
    contents.locations,
    store.writer,
    'WH-1',
  );
  const again = await WarehouseCommands.remove(
    contents.stocks,
    contents.locations,
    store.writer,
    'WH-1',
  );

  assert.equal(removed, true);
  assert.equal(again, false);
  assert.equal(store.size(), 0);
  assert.deepEqual(contents.calls, { stocks: 2, locations: 2 });
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 0, update: 0, delete: 2 });
});

test('removing a warehouse that holds stock fails and never writes', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);
  const contents = createContents({ stocks: true });

  await assert.rejects(
    () => WarehouseCommands.remove(contents.stocks, contents.locations, store.writer, 'WH-1'),
    (error) =>
      error instanceof WarehouseInUseError &&
      error.name === 'WarehouseInUseError' &&
      error.warehouseId.value === 'WH-1' &&
      error.holds === 'stock' &&
      error.message === 'the warehouse WH-1 still holds stock',
  );

  assert.ok(store.get('WH-1') instanceof Warehouse);
  assert.equal(store.size(), 1);
  assert.deepEqual(contents.calls, { stocks: 1, locations: 1 });
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 0, update: 0, delete: 0 });
});

test('removing a warehouse that holds locations fails and never writes', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);
  const contents = createContents({ locations: true });

  await assert.rejects(
    () => WarehouseCommands.remove(contents.stocks, contents.locations, store.writer, 'WH-1'),
    (error) =>
      error instanceof WarehouseInUseError &&
      error.name === 'WarehouseInUseError' &&
      error.warehouseId.value === 'WH-1' &&
      error.holds === 'locations' &&
      error.message === 'the warehouse WH-1 still holds locations',
  );

  assert.ok(store.get('WH-1') instanceof Warehouse);
  assert.equal(store.size(), 1);
  assert.deepEqual(contents.calls, { stocks: 1, locations: 1 });
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 0, update: 0, delete: 0 });
});

test('removing a warehouse that holds stock and locations fails naming both', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);
  const contents = createContents({ stocks: true, locations: true });

  await assert.rejects(
    () => WarehouseCommands.remove(contents.stocks, contents.locations, store.writer, 'WH-1'),
    (error) =>
      error instanceof WarehouseInUseError &&
      error.name === 'WarehouseInUseError' &&
      error.warehouseId.value === 'WH-1' &&
      error.holds === 'both' &&
      error.message === 'the warehouse WH-1 still holds stock and locations',
  );

  assert.ok(store.get('WH-1') instanceof Warehouse);
  assert.equal(store.size(), 1);
  assert.deepEqual(contents.calls, { stocks: 1, locations: 1 });
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 0, update: 0, delete: 0 });
});

test('removing a warehouse with an invalid id fails before asking any reader', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);
  const contents = createContents();

  await assert.rejects(
    () => WarehouseCommands.remove(contents.stocks, contents.locations, store.writer, '  '),
    (error) =>
      error instanceof WarehouseError &&
      error.name === 'InvalidWarehouseIdError' &&
      error.message === 'warehouse id must be a non-empty string',
  );

  assert.equal(store.size(), 1);
  assert.deepEqual(contents.calls, { stocks: 0, locations: 0 });
  assert.deepEqual(store.calls, { findById: 0, list: 0, insert: 0, update: 0, delete: 0 });
});

test('removing a warehouse asks the stock and location readers, never the warehouse repository', async () => {
  const store = createStore([warehouse('WH-1', 'Central')]);
  const contents = createContents();

  await WarehouseCommands.remove(contents.stocks, contents.locations, store.writer, ' WH-1 ');

  assert.equal(store.get('WH-1'), null);
  assert.equal(store.calls.findById, 0);
  assert.deepEqual(contents.calls, { stocks: 1, locations: 1 });
  assert.deepEqual(contents.asked(), ['stock:WH-1', 'locations:WH-1']);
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
