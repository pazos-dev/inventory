import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Location,
  LocationCommands,
  LocationError,
  LocationInUseError,
  LocationQueries,
  Stock,
  WarehouseError,
} from '../../dist/index.js';

/**
 * Doble del repositorio partido como el puerto. Cuenta llamadas por metodo: eso fija que cada
 * operacion hace una sola peticion, y `asked` guarda la ultima pagina pedida al lector.
 */
function createStore(initial = []) {
  const items = new Map(initial.map((location) => [location.id.value, location]));
  const calls = {
    findById: 0,
    listByWarehouse: 0,
    listByWarehouseAfter: 0,
    insert: 0,
    update: 0,
    delete: 0,
  };
  let asked = null;

  const reader = {
    findById: async (id) => {
      calls.findById += 1;
      return items.get(id.value) ?? null;
    },
    // Offset sobre el orden de id: el que pagina no lleva cursor, lleva el salto.
    listByWarehouse: async (warehouseId, query) => {
      calls.listByWarehouse += 1;
      asked = { warehouseId: warehouseId.value, ...query };
      const ordered = [...items.values()]
        .filter((location) => location.warehouseId.value === warehouseId.value)
        .sort((left, right) => left.id.value.localeCompare(right.id.value));

      return ordered.slice(query.offset, query.offset + query.limit);
    },
    // Keyset sobre el orden de id: desde el cursor hasta el final, nunca desde el principio.
    listByWarehouseAfter: async (warehouseId, after, limit) => {
      calls.listByWarehouseAfter += 1;
      asked = { warehouseId: warehouseId.value, after: after?.value ?? null, limit };
      const ordered = [...items.values()]
        .filter((location) => location.warehouseId.value === warehouseId.value)
        .sort((left, right) => left.id.value.localeCompare(right.id.value));

      if (after === null) {
        return ordered.slice(0, limit);
      }

      const cursor = ordered.findIndex((location) => location.id.equals(after));
      // Un cursor que no existe no puede responder una pagina vacia: cortaria el listado.
      if (cursor === -1) {
        throw new Error(`there is no location with id ${after.value}`);
      }

      return ordered.slice(cursor + 1, cursor + 1 + limit);
    },
    existsInWarehouse: async (warehouseId) =>
      [...items.values()].some((location) => location.warehouseId.value === warehouseId.value),
  };

  const writer = {
    insert: async (location) => {
      calls.insert += 1;
      const existing = items.get(location.id.value);
      if (existing !== undefined) {
        return { status: 'idTaken', location: existing };
      }
      items.set(location.id.value, location);
      return { status: 'inserted' };
    },
    update: async (location) => {
      calls.update += 1;
      if (!items.has(location.id.value)) {
        return false;
      }
      items.set(location.id.value, location);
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
    codes: () => [...items.values()].map((location) => location.code),
    asked: () => asked,
  };
}

function location(id, segments, warehouseId = 'WH-1') {
  return new Location({ id, warehouseId, segments });
}

/**
 * Lector de existencias de la ubicacion: solo responde lo que el borrado necesita. `held` son las
 * ubicaciones que tienen stock, y cada pedido queda contado para fijar que se pregunta una vez.
 */
function createStocks(held = []) {
  const located = new Set(held);
  const calls = { findByLocation: 0 };

  return {
    findByLocation: async (locationId) => {
      calls.findByLocation += 1;
      return located.has(locationId.value)
        ? [
            new Stock({
              articleId: 'ART-1',
              warehouseId: 'WH-1',
              locationId: locationId.value,
              quantity: 1,
            }),
          ]
        : [];
    },
    existsInWarehouse: async (warehouseId) => located.size > 0 && warehouseId.value === 'WH-1',
    calls,
  };
}

test('creating a location writes it once and never reads', async () => {
  const store = createStore();

  const result = await LocationCommands.create(store.writer, {
    id: ' LOC-1 ',
    warehouseId: 'WH-1',
    segments: [' E ', 'A', '3'],
  });

  assert.equal(result.status, 'created');
  assert.ok(result.location instanceof Location);
  assert.equal(result.location.id.value, 'LOC-1');
  assert.equal(result.location.warehouseId.value, 'WH-1');
  assert.equal(result.location.code, 'E-A-3');
  assert.equal(store.get('LOC-1').code, 'E-A-3');
  assert.deepEqual(store.calls, {
    findById: 0,
    listByWarehouse: 0,
    listByWarehouseAfter: 0,
    insert: 1,
    update: 0,
    delete: 0,
  });
});

test('creating a location whose id is already taken returns the stored one', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '3'])]);

  const result = await LocationCommands.create(store.writer, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['E', 'B', '1'],
  });

  assert.equal(result.status, 'idTaken');
  assert.equal(result.location.code, 'E-A-3');
  assert.equal(store.get('LOC-1').code, 'E-A-3');
  assert.equal(store.size(), 1);
  assert.deepEqual(store.calls, {
    findById: 0,
    listByWarehouse: 0,
    listByWarehouseAfter: 0,
    insert: 1,
    update: 0,
    delete: 0,
  });
});

test('creating an invalid location is rejected before writing', async () => {
  const store = createStore();

  await assert.rejects(
    () =>
      LocationCommands.create(store.writer, {
        id: 'LOC-1',
        warehouseId: 'WH-1',
        segments: ['E', 'A-3'],
      }),
    (error) =>
      error instanceof LocationError &&
      error.name === 'LocationSegmentSeparatorError' &&
      error.message === 'location segments cannot contain the separator "-"',
  );

  assert.equal(store.size(), 0);
  assert.equal(store.calls.insert, 0);
});

test('updating a location changes its form and keeps the stored warehouse', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '3'])]);

  // El DTO de cambio ni siquiera puede nombrar un almacen: el almacen guardado se conserva.
  const updated = await LocationCommands.update(store.reader, store.writer, {
    id: 'LOC-1',
    segments: ['E', 'A', '4'],
  });
  const missing = await LocationCommands.update(store.reader, store.writer, {
    id: 'LOC-9',
    segments: ['E', 'A', '9'],
  });

  assert.ok(updated instanceof Location);
  assert.equal(updated.code, 'E-A-4');
  assert.equal(updated.warehouseId.value, 'WH-1');
  assert.equal(store.get('LOC-1').code, 'E-A-4');
  assert.equal(store.get('LOC-1').warehouseId.value, 'WH-1');
  assert.equal(missing, null);
  assert.deepEqual(store.codes(), ['E-A-4']);
  // Se lee para no mover el almacen, y el que no existe no llega a escribirse.
  assert.deepEqual(store.calls, {
    findById: 2,
    listByWarehouse: 0,
    listByWarehouseAfter: 0,
    insert: 0,
    update: 1,
    delete: 0,
  });
});

test('removing a location without stock deletes it once', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '3'])]);
  const stocks = createStocks();

  const removed = await LocationCommands.remove(stocks, store.writer, ' LOC-1 ');

  assert.equal(removed, true);
  assert.equal(store.size(), 0);
  assert.equal(stocks.calls.findByLocation, 1);
  assert.deepEqual(store.calls, {
    findById: 0,
    listByWarehouse: 0,
    listByWarehouseAfter: 0,
    insert: 0,
    update: 0,
    delete: 1,
  });
});

test('removing a location that still holds stock fails and never writes', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '3'])]);
  const stocks = createStocks(['LOC-1']);

  await assert.rejects(
    () => LocationCommands.remove(stocks, store.writer, 'LOC-1'),
    (error) =>
      error instanceof LocationInUseError &&
      error.name === 'LocationInUseError' &&
      error.message === 'the location LOC-1 still holds stock',
  );

  assert.ok(store.get('LOC-1') instanceof Location);
  assert.equal(store.size(), 1);
  assert.equal(stocks.calls.findByLocation, 1);
  assert.deepEqual(store.calls, {
    findById: 0,
    listByWarehouse: 0,
    listByWarehouseAfter: 0,
    insert: 0,
    update: 0,
    delete: 0,
  });
});

test('removing an unknown location still answers false', async () => {
  const store = createStore();
  const stocks = createStocks();

  const removed = await LocationCommands.remove(stocks, store.writer, 'LOC-9');

  assert.equal(removed, false);
  assert.equal(stocks.calls.findByLocation, 1);
  assert.deepEqual(store.calls, {
    findById: 0,
    listByWarehouse: 0,
    listByWarehouseAfter: 0,
    insert: 0,
    update: 0,
    delete: 1,
  });
});

test('reading a location returns it, and an unknown id returns null', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '3'])]);

  const found = await LocationQueries.get(store.reader, 'LOC-1');
  const missing = await LocationQueries.get(store.reader, 'LOC-9');

  assert.ok(found instanceof Location);
  assert.equal(found.code, 'E-A-3');
  assert.equal(missing, null);
  assert.equal(store.calls.findById, 2);
});

test('listing the locations of a warehouse pages with one extra and reports hasMore', async () => {
  const store = createStore([
    location('LOC-1', ['E', 'A', '1']),
    location('LOC-2', ['E', 'A', '2']),
    location('LOC-3', ['E', 'A', '3']),
    location('LOC-4', ['E', 'B', '1'], 'WH-2'),
  ]);

  const first = await LocationQueries.listByWarehouse(store.reader, ' WH-1 ', {
    limit: 2,
    offset: 0,
  });

  assert.deepEqual(
    first.items.map((item) => item.id.value),
    ['LOC-1', 'LOC-2'],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(store.asked(), { warehouseId: 'WH-1', limit: 3, offset: 0 });

  const second = await LocationQueries.listByWarehouse(store.reader, 'WH-1', {
    limit: 2,
    offset: 2,
  });

  assert.deepEqual(
    second.items.map((item) => item.id.value),
    ['LOC-3'],
  );
  assert.equal(second.hasMore, false);
  assert.equal(store.calls.listByWarehouse, 2);
});

test('listing the locations of a warehouse by offset beyond the end returns an empty page', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  const page = await LocationQueries.listByWarehouse(store.reader, 'WH-1', {
    limit: 10,
    offset: 9,
  });

  // Un salto mas alla del final es el final del listado, no un error: el que pagina por offset no
  // tiene una identidad que comprobar.
  assert.deepEqual(page.items, []);
  assert.equal(page.hasMore, false);
});

test('listing the locations of a warehouse without locations returns an empty page', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  const page = await LocationQueries.listByWarehouse(store.reader, 'WH-2', {
    limit: 10,
    offset: 0,
  });

  assert.deepEqual(page.items, []);
  assert.equal(page.hasMore, false);
});

test('listing with an invalid warehouse id fails before asking the port', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  await assert.rejects(
    () => LocationQueries.listByWarehouse(store.reader, '  ', { limit: 10, offset: 0 }),
    (error) =>
      error instanceof WarehouseError &&
      error.name === 'InvalidWarehouseIdError' &&
      error.message === 'warehouse id must be a non-empty string',
  );

  assert.equal(store.asked(), null);
  assert.equal(store.calls.listByWarehouse, 0);
});

test('listing with an invalid offset fails before asking the port', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  await assert.rejects(
    () => LocationQueries.listByWarehouse(store.reader, 'WH-1', { limit: 10, offset: -1 }),
    (error) => error.name === 'InvalidPageOffsetError',
  );

  assert.equal(store.asked(), null);
  assert.equal(store.calls.listByWarehouse, 0);
});

test('listing by cursor pages with one extra and reports hasMore', async () => {
  const store = createStore([
    location('LOC-1', ['E', 'A', '1']),
    location('LOC-2', ['E', 'A', '2']),
    location('LOC-3', ['E', 'A', '3']),
    location('LOC-4', ['E', 'B', '1'], 'WH-2'),
  ]);

  const first = await LocationQueries.listByWarehouseAfter(store.reader, ' WH-1 ', null, 2);

  assert.deepEqual(
    first.items.map((item) => item.id.value),
    ['LOC-1', 'LOC-2'],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(store.asked(), { warehouseId: 'WH-1', after: null, limit: 3 });

  const second = await LocationQueries.listByWarehouseAfter(store.reader, 'WH-1', 'LOC-2', 2);

  assert.deepEqual(
    second.items.map((item) => item.id.value),
    ['LOC-3'],
  );
  assert.equal(second.hasMore, false);
  assert.deepEqual(store.asked(), { warehouseId: 'WH-1', after: 'LOC-2', limit: 3 });
  assert.equal(store.calls.listByWarehouseAfter, 2);
});

test('listing by cursor an empty warehouse returns an empty page', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  const page = await LocationQueries.listByWarehouseAfter(store.reader, 'WH-2', null, 10);

  assert.deepEqual(page.items, []);
  assert.equal(page.hasMore, false);
});

test('listing by cursor with an invalid warehouse id fails before asking the port', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  await assert.rejects(
    () => LocationQueries.listByWarehouseAfter(store.reader, '  ', null, 10),
    (error) =>
      error instanceof WarehouseError &&
      error.name === 'InvalidWarehouseIdError' &&
      error.message === 'warehouse id must be a non-empty string',
  );

  assert.equal(store.asked(), null);
  assert.equal(store.calls.listByWarehouseAfter, 0);
});

test('listing by cursor with an invalid cursor id fails before asking the port', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  await assert.rejects(
    () => LocationQueries.listByWarehouseAfter(store.reader, 'WH-1', '  ', 10),
    (error) => error instanceof LocationError && error.name === 'InvalidLocationIdError',
  );

  assert.equal(store.asked(), null);
  assert.equal(store.calls.listByWarehouseAfter, 0);
});

test('reading with an invalid id fails instead of reporting absence', async () => {
  const store = createStore([location('LOC-1', ['E', 'A', '1'])]);

  await assert.rejects(
    () => LocationQueries.get(store.reader, ' '),
    (error) => error instanceof LocationError && error.name === 'InvalidLocationIdError',
  );

  assert.equal(store.calls.findById, 0);
});
