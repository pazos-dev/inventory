import assert from 'node:assert/strict';
import test from 'node:test';

import {
  articleCatalogContract,
  locationDirectoryContract,
  locationReaderContract,
  locationWriterContract,
  lotArrivalReaderContract,
  movementReaderContract,
  movementWriterContract,
  reservationReaderContract,
  reservationWriterContract,
  stockMinimumReaderContract,
  stockMinimumWriterContract,
  stockReaderContract,
  stockRepositoryContract,
  unitOfWorkContract,
  warehouseReaderContract,
  warehouseWriterContract,
} from '../../dist/contracts/index.js';
import {
  CompanyId,
  lotIdentity,
  Movement,
  Stock,
  StockVersionConflictError,
  Warehouse,
} from '../../dist/index.js';

// Dobles en memoria: existen solo para ejecutar las suites de contrato una vez. Un adaptador real
// corre las mismas suites contra su motor.

const occurredAt = new Date('2026-01-15T10:00:00.000Z');

const movementSeed = ['MOV-1', 'MOV-2', 'MOV-3'].map(
  (id, index) =>
    new Movement({
      id,
      articleId: 'ART-1',
      originWarehouseId: null,
      destinationWarehouseId: 'WH-1',
      quantity: index + 1,
      occurredAt,
      reason: 'purchase',
    }),
);

const warehouseSeed = ['WH-1', 'WH-2', 'WH-3'].map(
  (id) => new Warehouse({ id, name: `Almacen ${id}` }),
);

function stockKey(articleId, warehouseId, lotId, locationId) {
  return JSON.stringify([articleId, warehouseId, lotId ?? null, locationId ?? null]);
}

/** Texto o nulo: el nulo va primero, como lo declara el contrato de la lectura por articulo. */
function compareNullableText(left, right) {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;

  return left < right ? -1 : 1;
}

function compareText(left, right) {
  return left === right ? 0 : left < right ? -1 : 1;
}

/** La terna del contrato: almacen, despues lote con los nulos primero, despues ubicacion. */
function compareStockOrder(left, right) {
  return (
    compareText(left.warehouseId.value, right.warehouseId.value) ||
    compareNullableText(left.lotId?.value ?? null, right.lotId?.value ?? null) ||
    compareNullableText(left.locationId?.value ?? null, right.locationId?.value ?? null)
  );
}

function hasStockKey(stock, after) {
  return (
    stock.warehouseId.value === after.warehouseId.value &&
    (stock.lotId?.value ?? null) === (after.lotId?.value ?? null) &&
    (stock.locationId?.value ?? null) === (after.locationId?.value ?? null)
  );
}

function createMovementWriter() {
  const movements = new Map();

  return {
    insert: async (movement) => {
      const stored = movements.get(movement.id.value);
      if (stored !== undefined) {
        return { status: 'alreadyRecorded', movement: stored };
      }

      movements.set(movement.id.value, movement);
      return { status: 'inserted' };
    },
  };
}

function createMovementReader(seed) {
  // El doble conserva el orden en que se sembraron: el puerto promete orden de registro, no orden
  // por `occurredAt` ni por id.
  const ordered = [...seed];
  const movements = new Map(ordered.map((movement) => [movement.id.value, movement]));

  return {
    findById: async (id) => movements.get(id.value) ?? null,
    list: async (query) => ordered.slice(query.offset, query.offset + query.limit),
    // Keyset sobre el orden sembrado: desde el cursor hasta el final, nunca desde el principio.
    listAfter: async (after, limit) => {
      if (after === null) {
        return ordered.slice(0, limit);
      }

      const cursor = ordered.findIndex((movement) => movement.id.equals(after));
      // Un cursor que no existe no puede responder una pagina vacia: cortaria la historia.
      if (cursor === -1) {
        throw new Error(`there is no movement with id ${after.value}`);
      }

      return ordered.slice(cursor + 1, cursor + 1 + limit);
    },
    findByReference: async (reference) =>
      ordered.filter((movement) => movement.reference === reference),
    findByArticle: async (articleId, query) =>
      ordered
        .filter((movement) => movement.articleId.equals(articleId))
        .slice(query.offset, query.offset + query.limit),
  };
}

/** Catalogo de otro motor: solo sabe si el articulo existe y con que politica de lote. */
function createArticleCatalog(seed = []) {
  const articles = new Map(seed.map((item) => [item.articleId, item.lotPolicy]));

  return {
    company: new CompanyId('catalog-contract'),
    describe: async (id) => ({
      exists: articles.has(id.value),
      lotPolicy: articles.get(id.value) ?? 'none',
    }),
  };
}

function createStockRepository(initial = []) {
  const key = (stock) =>
    stockKey(
      stock.articleId.value,
      stock.warehouseId.value,
      stock.lotId?.value ?? null,
      stock.locationId?.value ?? null,
    );
  // La clave del puerto a partir de la existencia: es la que lleva el error de version.
  const keyOfStock = (stock) => ({
    articleId: stock.articleId,
    warehouseId: stock.warehouseId,
    lotId: stock.lotId,
    locationId: stock.locationId,
  });
  const stocks = new Map(initial.map((stock) => [key(stock), stock]));
  const write = async (batch) => {
    for (const stock of batch) {
      stocks.set(key(stock), stock);
    }
  };

  /** Las apariciones de cada identidad, en el orden del lote, una ronda por posicion. */
  const roundsOf = (batch) => {
    const occurrences = new Map();

    for (const stock of batch) {
      const identity = key(stock);
      const seen = occurrences.get(identity);

      if (seen === undefined) {
        occurrences.set(identity, [stock]);
        continue;
      }

      seen.push(stock);
    }

    const rounds = [];

    for (const seen of occurrences.values()) {
      seen.forEach((stock, index) => {
        rounds[index] ??= [];
        rounds[index].push(stock);
      });
    }

    return rounds;
  };

  /**
   * El invariante del puerto: la version que trae cada existencia continua la guardada, y la
   * ausencia cuenta como cero, asi que la primera escritura lleva uno. Un lote con una escritura
   * vieja no escribe ninguna de sus existencias.
   *
   * Un lote puede repetir una identidad y se escribe en orden, asi que el doble arma las mismas
   * rondas que el adaptador —la primera aparicion de cada identidad, despues la segunda— y escribe
   * sobre una copia: el rechazo de cualquier ronda no deja la anterior aplicada.
   */
  const saveMany = async (batch) => {
    const staged = new Map(stocks);

    for (const round of roundsOf(batch)) {
      for (const stock of round) {
        const stored = staged.get(key(stock));

        if (stored === undefined) {
          if (stock.version !== 1) {
            throw StockVersionConflictError.withoutRow(keyOfStock(stock), stock.version);
          }
        } else if (stored.version !== stock.version - 1) {
          throw StockVersionConflictError.stale(keyOfStock(stock), stock.version, stored.version);
        }

        staged.set(key(stock), stock);
      }
    }

    stocks.clear();

    for (const [identity, stock] of staged) {
      stocks.set(identity, stock);
    }
  };

  /** Las existencias del articulo que el filtro deja pasar, en el orden del contrato. */
  const matching = (articleId, filter) =>
    [...stocks.values()]
      .filter(
        (stock) =>
          stock.articleId.value === articleId.value &&
          (filter?.warehouseId === undefined ||
            stock.warehouseId.value === filter.warehouseId.value) &&
          (filter?.locationId === undefined ||
            stock.locationId?.value === filter.locationId.value),
      )
      .sort(compareStockOrder);

  /** La existencia con otra version: la que va a tener la fila una vez reescrita. */
  const atVersion = (stock, version) =>
    new Stock({
      articleId: stock.articleId.value,
      warehouseId: stock.warehouseId.value,
      lotId: stock.lotId?.value ?? null,
      locationId: stock.locationId?.value ?? null,
      quantity: stock.quantity.value,
      version,
    });

  return {
    findMany: async (keys) =>
      keys.flatMap(({ articleId, warehouseId, lotId, locationId }) => {
        const found = stocks.get(
          stockKey(
            articleId.value,
            warehouseId.value,
            lotId?.value ?? null,
            locationId?.value ?? null,
          ),
        );
        return found === undefined ? [] : [found];
      }),
    // Offset sobre la terna del contrato: el que pagina no lleva cursor, lleva el salto.
    findByArticle: async (articleId, query, filter) =>
      matching(articleId, filter).slice(query.offset, query.offset + query.limit),
    // Keyset sobre la terna del contrato: desde el cursor hasta el final, nunca desde el principio.
    findByArticleAfter: async (articleId, after, limit, filter) => {
      const ordered = matching(articleId, filter);

      if (after === null) {
        return ordered.slice(0, limit);
      }

      // El cursor es una clave de este articulo: comparar solo almacen, lote y ubicacion aceptaria la
      // clave de otro articulo, que es un valor legal aca, y la pagina arrancaria en el medio.
      if (after.articleId.value !== articleId.value) {
        throw new Error(`there is no stock of ${articleId.value} with the key of ${after.articleId.value}`);
      }

      const cursor = ordered.findIndex((stock) => hasStockKey(stock, after));
      // Un cursor que no existe no puede responder una pagina vacia: cortaria la lectura.
      if (cursor === -1) {
        throw new Error(`there is no stock with the key of ${after.warehouseId.value}`);
      }

      return ordered.slice(cursor + 1, cursor + 1 + limit);
    },
    findByLocation: async (locationId) =>
      [...stocks.values()].filter((stock) => stock.locationId?.value === locationId.value),
    findByPairs: async (pairs) =>
      [...stocks.values()].filter((stock) =>
        pairs.some(
          (pair) =>
            stock.articleId.value === pair.articleId.value &&
            stock.warehouseId.value === pair.warehouseId.value,
        ),
      ),
    existsInWarehouse: async (warehouseId) =>
      [...stocks.values()].some((stock) => stock.warehouseId.value === warehouseId.value),
    // En memoria no hay concurrencia que frenar: el doble no bloquea nada.
    lockByPairs: async () => {},
    saveMany,
    /**
     * La reescritura es una epoca, como la del adaptador: cada fila guardada deja la version del lote
     * o la siguiente a la guardada, la que este mas adelante, asi un lector que leyo antes de
     * reconstruir no puede continuarla. Lo que no estaba guardado lleva la version calculada.
     */
    replaceAll: async (batch) => {
      const replaced = new Map();

      for (const stock of batch) {
        const stored = stocks.get(key(stock));
        const version =
          stored === undefined ? stock.version : Math.max(stock.version, stored.version + 1);
        replaced.set(key(stock), version === stock.version ? stock : atVersion(stock, version));
      }

      stocks.clear();

      for (const [identity, stock] of replaced) {
        stocks.set(identity, stock);
      }
    },
    seedStocks: write,
  };
}

function createStockMinimums(initial = []) {
  const pairKey = (articleId, warehouseId) => JSON.stringify([articleId, warehouseId]);
  const minimums = new Map(
    initial.map((minimum) => [pairKey(minimum.articleId.value, minimum.warehouseId.value), minimum]),
  );
  const save = async (minimum) => {
    minimums.set(pairKey(minimum.articleId.value, minimum.warehouseId.value), minimum);
  };

  return {
    findMany: async (keys) =>
      keys.flatMap(({ articleId, warehouseId }) => {
        const found = minimums.get(pairKey(articleId.value, warehouseId.value));
        return found === undefined ? [] : [found];
      }),
    save,
    remove: async ({ articleId, warehouseId }) => {
      minimums.delete(pairKey(articleId.value, warehouseId.value));
    },
    seedMinimums: async (batch) => {
      for (const minimum of batch) {
        await save(minimum);
      }
    },
  };
}

/** Escritor y lector sobre el mismo guardado: el minimo guardado se lee por el puerto de lectura. */
function createMinimumHarness() {
  const minimums = createStockMinimums();

  return { writer: minimums, reader: minimums };
}

function createWarehouseWriter() {
  const warehouses = new Map();

  return {
    insert: async (warehouse) => {
      const stored = warehouses.get(warehouse.id.value);
      if (stored !== undefined) {
        return { status: 'idTaken', warehouse: stored };
      }

      warehouses.set(warehouse.id.value, warehouse);
      return { status: 'inserted' };
    },
    update: async (warehouse) => {
      if (!warehouses.has(warehouse.id.value)) return false;

      warehouses.set(warehouse.id.value, warehouse);
      return true;
    },
    delete: async (id) => warehouses.delete(id.value),
  };
}

function createWarehouseReader(seed) {
  const ordered = [...seed];
  const warehouses = new Map(ordered.map((warehouse) => [warehouse.id.value, warehouse]));

  return {
    findById: async (id) => warehouses.get(id.value) ?? null,
    list: async (query) => ordered.slice(query.offset, query.offset + query.limit),
  };
}

/**
 * Reservas en memoria: el estado se cambia guardando la instancia nueva que devuelve `withStatus`,
 * porque la reserva es inmutable.
 */
function createReservationStore() {
  const reservations = new Map();

  return {
    findById: async (id) => reservations.get(id.value) ?? null,
    findActiveFor: async (pairs, options) => {
      const counted = options?.includeExpired === true ? ['active', 'expired'] : ['active'];

      return [...reservations.values()].filter(
        (reservation) =>
          counted.includes(reservation.status) &&
          pairs.some(
            (pair) =>
              reservation.articleId.value === pair.articleId.value &&
              reservation.warehouseId.value === pair.warehouseId.value,
          ),
      );
    },
    findByReference: async (reference) =>
      [...reservations.values()].filter(
        (reservation) => reservation.reference === reference,
      ),
    insert: async (reservation) => {
      const stored = reservations.get(reservation.id.value);
      if (stored !== undefined) {
        return { status: 'idTaken', reservation: stored };
      }

      reservations.set(reservation.id.value, reservation);
      return { status: 'inserted' };
    },
    updateStatus: async (id, status) => {
      const stored = reservations.get(id.value);
      if (stored === undefined) {
        return false;
      }

      // Reintentar el mismo estado no es una transicion: responde que si y no cambia nada.
      if (stored.status === status) {
        return true;
      }

      reservations.set(id.value, stored.withStatus(status));
      return true;
    },
  };
}

/** Escritor y lector sobre el mismo guardado: el estado escrito se lee por el puerto de lectura. */
function createReservationHarness() {
  const reservations = createReservationStore();

  return { writer: reservations, reader: reservations };
}

/** Lector y escritor de ubicaciones sobre el mismo mapa: el sembrado se lee por el puerto de lectura. */
function createLocationStore() {
  const locations = new Map();

  /** Las ubicaciones del almacen en el orden del contrato. */
  const ordered = (warehouseId) =>
    [...locations.values()]
      .filter((location) => location.warehouseId.value === warehouseId.value)
      .sort((left, right) => left.id.value.localeCompare(right.id.value));

  return {
    findById: async (id) => locations.get(id.value) ?? null,
    // Offset sobre el orden de id: el que pagina no lleva cursor, lleva el salto.
    listByWarehouse: async (warehouseId, query) =>
      ordered(warehouseId).slice(query.offset, query.offset + query.limit),
    // Keyset sobre el orden de id: desde el cursor hasta el final, nunca desde el principio.
    listByWarehouseAfter: async (warehouseId, after, limit) => {
      const all = ordered(warehouseId);

      if (after === null) {
        return all.slice(0, limit);
      }

      const cursor = all.findIndex((location) => location.id.equals(after));
      // Un cursor que no existe no puede responder una pagina vacia: cortaria el listado.
      if (cursor === -1) {
        throw new Error(`there is no location with id ${after.value}`);
      }

      return all.slice(cursor + 1, cursor + 1 + limit);
    },
    existsInWarehouse: async (warehouseId) =>
      [...locations.values()].some(
        (location) => location.warehouseId.value === warehouseId.value,
      ),
    insert: async (location) => {
      const stored = locations.get(location.id.value);
      if (stored !== undefined) {
        return { status: 'idTaken', location: stored };
      }

      locations.set(location.id.value, location);
      return { status: 'inserted' };
    },
    update: async (location) => {
      if (!locations.has(location.id.value)) return false;

      locations.set(location.id.value, location);
      return true;
    },
    delete: async (id) => locations.delete(id.value),
    seedLocations: async (batch) => {
      for (const location of batch) {
        locations.set(location.id.value, location);
      }
    },
  };
}

/** Directorio de ubicaciones: solo sabe si el par almacen + ubicacion existe. */
function createLocationDirectory() {
  const places = new Set();

  return {
    existsIn: async (warehouseId, locationId) =>
      places.has(JSON.stringify([warehouseId.value, locationId.value])),
    seedLocations: async (batch) => {
      for (const location of batch) {
        places.add(JSON.stringify([location.warehouseId.value, location.id.value]));
      }
    },
  };
}

/**
 * Orden de ingreso en memoria: la secuencia es la posicion del sembrado, como el historial real. El
 * primer ingreso de una identidad es el que queda, asi que sembrarla dos veces no la rejuvenece.
 */
function createLotArrivals() {
  const entries = new Map();
  let seq = 0;

  return {
    firstEntryOrder: async (keys) => {
      const found = new Map();

      for (const key of keys) {
        const identity = lotIdentity(key.articleId, key.warehouseId, key.lotId);
        const stored = entries.get(identity);

        if (stored !== undefined) {
          found.set(identity, stored);
        }
      }

      return found;
    },
    seedEntries: async (keys) => {
      for (const key of keys) {
        seq += 1;
        const identity = lotIdentity(key.articleId, key.warehouseId, key.lotId);

        if (!entries.has(identity)) {
          entries.set(identity, seq);
        }
      }
    },
  };
}

const unitOfWorkRequests = [];

function createUnitOfWork() {
  const transaction = { depth: 0 };

  return {
    run: async (work, request) => {
      if (request !== undefined) {
        unitOfWorkRequests.push(request);
      }
      transaction.depth += 1;
      try {
        return await work();
      } finally {
        transaction.depth -= 1;
      }
    },
  };
}

movementWriterContract({ createWriter: createMovementWriter });

movementReaderContract({
  createReader: (seed) => createMovementReader(seed ?? movementSeed),
  seed: movementSeed,
});

stockRepositoryContract({
  createRepository: createStockRepository,
  seedStocks: async (repository, stocks) => {
    await repository.seedStocks(stocks);
  },
});

stockReaderContract({
  createReader: createStockRepository,
  seedStocks: async (reader, stocks) => {
    await reader.seedStocks(stocks);
  },
});

stockMinimumReaderContract({ createReader: createStockMinimums });

stockMinimumWriterContract({ createHarness: createMinimumHarness });

articleCatalogContract({ createCatalog: createArticleCatalog });

warehouseWriterContract({ createWriter: createWarehouseWriter });

warehouseReaderContract({
  createReader: () => createWarehouseReader(warehouseSeed),
  seed: warehouseSeed,
});

reservationWriterContract({ createHarness: createReservationHarness });

reservationReaderContract({
  createReader: createReservationStore,
  seedReservations: async (reader, reservations) => {
    for (const reservation of reservations) {
      await reader.insert(reservation);
    }
  },
});

locationWriterContract({ createWriter: () => createLocationStore() });

locationDirectoryContract({
  createDirectory: () => createLocationDirectory(),
  seedLocations: async (directory, locations) => {
    await directory.seedLocations(locations);
  },
});

locationReaderContract({
  createReader: () => createLocationStore(),
  seedLocations: async (reader, locations) => {
    await reader.seedLocations(locations);
  },
});

lotArrivalReaderContract({
  createReader: createLotArrivals,
  seedEntries: async (reader, keys) => {
    await reader.seedEntries(keys);
  },
});

unitOfWorkContract({ createUnitOfWork, requests: () => unitOfWorkRequests });

test('the contracts subpath exposes exactly the sixteen suites', async () => {
  const contracts = await import('@pazos-dev/inventory-core/contracts');

  assert.deepEqual(Object.keys(contracts).sort(), [
    'articleCatalogContract',
    'locationDirectoryContract',
    'locationReaderContract',
    'locationWriterContract',
    'lotArrivalReaderContract',
    'movementReaderContract',
    'movementWriterContract',
    'reservationReaderContract',
    'reservationWriterContract',
    'stockMinimumReaderContract',
    'stockMinimumWriterContract',
    'stockReaderContract',
    'stockRepositoryContract',
    'unitOfWorkContract',
    'warehouseReaderContract',
    'warehouseWriterContract',
  ]);
});
