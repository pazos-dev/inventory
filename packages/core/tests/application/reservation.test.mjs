import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ApplicationError,
  ArticleIdError,
  InsufficientAvailableStockError,
  Reservation,
  ReservationCommands,
  ReservationError,
  ReservationQueries,
  Stock,
  WarehouseError,
} from '../../dist/index.js';

const article = 'ART-1';
const first = 'WH-1';

function stockOf(lotId, quantity) {
  return new Stock({ articleId: article, warehouseId: first, lotId, locationId: null, quantity });
}

function reservationDto(id, reference, quantity = 1) {
  return {
    id,
    articleId: article,
    warehouseId: first,
    lotId: null,
    locationId: null,
    quantity,
    reference,
    expiresAt: null,
  };
}

function reservationOf(id, reference, quantity = 1, status = 'active') {
  const reservation = new Reservation(reservationDto(id, reference, quantity));

  return status === 'active' ? reservation : reservation.withStatus(status);
}

/** Doble del lector de existencias: solo responde por pares y cuenta cada lectura. */
function createStockReader(initial = []) {
  const stocks = [...initial];
  const calls = { findByPairs: 0 };

  return {
    reader: {
      findByPairs: async (pairs) => {
        calls.findByPairs += 1;
        return stocks.filter((stock) =>
          pairs.some(
            (pair) =>
              stock.articleId.value === pair.articleId.value &&
              stock.warehouseId.value === pair.warehouseId.value,
          ),
        );
      },
      existsInWarehouse: async (warehouseId) =>
        stocks.some((stock) => stock.warehouseId.value === warehouseId.value),
    },
    calls,
  };
}

/**
 * Doble en memoria del lector y del escritor de reservas: comparten el mapa, asi lo que guarda un
 * comando lo lee la consulta. La reserva es inmutable, asi que cambiarle el estado es guardar la
 * instancia nueva que devuelve `withStatus`.
 */
function createReservationStore(initial = []) {
  const reservations = new Map(initial.map((reservation) => [reservation.id.value, reservation]));
  const calls = { findById: 0, findActiveFor: 0, findByReference: 0, insert: 0, updateStatus: 0 };

  const reader = {
    findById: async (id) => {
      calls.findById += 1;
      return reservations.get(id.value) ?? null;
    },
    findActiveFor: async (pairs) => {
      calls.findActiveFor += 1;
      return [...reservations.values()].filter(
        (reservation) =>
          reservation.status === 'active' &&
          pairs.some(
            (pair) =>
              reservation.articleId.value === pair.articleId.value &&
              reservation.warehouseId.value === pair.warehouseId.value,
          ),
      );
    },
    findByReference: async (reference) => {
      calls.findByReference += 1;
      return [...reservations.values()].filter(
        (reservation) => reservation.reference === reference,
      );
    },
  };

  const writer = {
    insert: async (reservation) => {
      calls.insert += 1;
      const stored = reservations.get(reservation.id.value);
      if (stored !== undefined) {
        return { status: 'idTaken', reservation: stored };
      }

      reservations.set(reservation.id.value, reservation);
      return { status: 'inserted' };
    },
    updateStatus: async (id, status) => {
      calls.updateStatus += 1;
      const stored = reservations.get(id.value);
      if (stored === undefined) {
        return false;
      }

      reservations.set(id.value, stored.withStatus(status));
      return true;
    },
  };

  return {
    reader,
    writer,
    calls,
    size: () => reservations.size,
  };
}

/** Puertos que fallan si los tocan: la identidad se valida antes de pedirle algo al adaptador. */
function createForbiddenPorts() {
  const refuse = () => {
    throw new Error('the port must not be asked with an invalid identity');
  };

  return {
    stocks: { findByPairs: refuse },
    reader: { findById: refuse, findActiveFor: refuse, findByReference: refuse },
    writer: { insert: refuse, updateStatus: refuse },
  };
}

test('reserving inserts the reservation and returns it', async () => {
  const stocks = createStockReader([stockOf(null, 5)]);
  const store = createReservationStore();

  const reserved = await ReservationCommands.reserve(stocks.reader, store.reader, store.writer, {
    ...reservationDto(' RSV-1 ', '  SALE-9  ', 3),
  });

  assert.ok(reserved instanceof Reservation);
  assert.equal(reserved.id.value, 'RSV-1');
  assert.equal(reserved.status, 'active');
  assert.equal(reserved.reference, 'SALE-9');
  assert.deepEqual(stocks.calls, { findByPairs: 1 });
  // El alta consulta el id antes de medir la disponible: es lo que hace idempotente al reintento.
  assert.deepEqual(store.calls, {
    findById: 1,
    findActiveFor: 1,
    findByReference: 0,
    insert: 1,
    updateStatus: 0,
  });

  const found = await ReservationQueries.get(store.reader, 'RSV-1');

  assert.ok(found instanceof Reservation);
  assert.equal(found.quantity.value, 3);
});

test('reserving counts every active reservation of the pair, whatever its reference', async () => {
  const stocks = createStockReader([stockOf('LOT-1', 5), stockOf('LOT-2', 7)]);
  const store = createReservationStore([
    reservationOf('RSV-A', 'SALE-1', 3),
    reservationOf('RSV-B', 'SALE-2', 4),
    reservationOf('RSV-C', 'SALE-3', 50, 'released'),
    reservationOf('RSV-D', 'SALE-4', 50, 'consumed'),
  ]);

  // La existencia fisica es la suma de los lotes del par: 12. Las dos reservas activas suman 7, y
  // las liberadas y consumidas no cuentan, asi que la disponible es 5.
  await assert.rejects(
    () =>
      ReservationCommands.reserve(stocks.reader, store.reader, store.writer, {
        ...reservationDto('RSV-NEW', 'SALE-9', 6),
      }),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error instanceof ApplicationError &&
      error instanceof ReservationError === false &&
      error.name === 'InsufficientAvailableStockError' &&
      error.available === 5 &&
      error.requested === 6 &&
      error.pair.articleId.value === article &&
      error.pair.warehouseId.value === first,
  );
  assert.equal(store.size(), 4);
  assert.equal(store.calls.insert, 0);
});

test('reserving exactly the available quantity is allowed', async () => {
  const stocks = createStockReader([stockOf('LOT-1', 5), stockOf('LOT-2', 7)]);
  const store = createReservationStore([reservationOf('RSV-A', 'SALE-1', 3)]);

  const reserved = await ReservationCommands.reserve(stocks.reader, store.reader, store.writer, {
    ...reservationDto('RSV-NEW', 'SALE-9', 9),
  });

  assert.equal(reserved.quantity.value, 9);
  assert.equal(store.size(), 2);
});

test('reserving a pair with no stock answers nothing available', async () => {
  const stocks = createStockReader();
  const store = createReservationStore();

  await assert.rejects(
    () =>
      ReservationCommands.reserve(stocks.reader, store.reader, store.writer, {
        ...reservationDto('RSV-NEW', 'SALE-9', 1),
      }),
    (error) => error instanceof InsufficientAvailableStockError && error.available === 0,
  );
  assert.equal(store.calls.insert, 0);
});

test('reserving an invalid identity fails before any port is asked', async () => {
  const ports = createForbiddenPorts();

  await assert.rejects(
    () =>
      ReservationCommands.reserve(ports.stocks, ports.reader, ports.writer, {
        ...reservationDto('RSV-NEW', 'SALE-9', 1),
        articleId: '   ',
      }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
  await assert.rejects(
    () =>
      ReservationCommands.reserve(ports.stocks, ports.reader, ports.writer, {
        ...reservationDto('RSV-NEW', 'SALE-9', 1),
        warehouseId: '',
      }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
  await assert.rejects(
    () =>
      ReservationCommands.reserve(ports.stocks, ports.reader, ports.writer, {
        ...reservationDto('  ', 'SALE-9', 1),
      }),
    (error) => error instanceof ReservationError && error.name === 'InvalidReservationIdError',
  );
  await assert.rejects(
    () =>
      ReservationCommands.reserve(ports.stocks, ports.reader, ports.writer, {
        ...reservationDto('RSV-NEW', 'SALE-9', 0),
      }),
    (error) =>
      error instanceof ReservationError && error.name === 'InvalidReservationQuantityError',
  );
});

test('releasing an active reservation moves it to released', async () => {
  const store = createReservationStore([reservationOf('RSV-1', 'SALE-9', 3)]);

  const released = await ReservationCommands.release(store.reader, store.writer, 'RSV-1');

  assert.equal(released, true);
  const found = await ReservationQueries.get(store.reader, 'RSV-1');

  assert.ok(found instanceof Reservation);
  assert.equal(found.status, 'released');
  assert.deepEqual(store.calls, {
    findById: 2,
    findActiveFor: 0,
    findByReference: 0,
    insert: 0,
    updateStatus: 1,
  });
});

test('consuming an active reservation moves it to consumed', async () => {
  const store = createReservationStore([reservationOf('RSV-1', 'SALE-9', 3)]);

  const consumed = await ReservationCommands.consume(store.reader, store.writer, 'RSV-1');

  assert.equal(consumed, true);
  const found = await ReservationQueries.get(store.reader, 'RSV-1');

  assert.equal(found.status, 'consumed');
});

test('moving a reservation away from a status it already left fails without writing', async () => {
  const store = createReservationStore([reservationOf('RSV-1', 'SALE-9', 3, 'released')]);

  // Repetir el estado pedido es exito; consumir una liberada es una transicion invalida.
  assert.equal(await ReservationCommands.release(store.reader, store.writer, 'RSV-1'), true);
  await assert.rejects(
    () => ReservationCommands.consume(store.reader, store.writer, 'RSV-1'),
    (error) =>
      error instanceof ReservationError && error.name === 'InvalidReservationTransitionError',
  );
  assert.equal(store.calls.updateStatus, 0);
  assert.equal((await ReservationQueries.get(store.reader, 'RSV-1')).status, 'released');
});

test('releasing or consuming an unknown reservation answers false', async () => {
  const store = createReservationStore();

  assert.equal(await ReservationCommands.release(store.reader, store.writer, 'RSV-404'), false);
  assert.equal(await ReservationCommands.consume(store.reader, store.writer, 'RSV-404'), false);
  assert.equal(store.calls.updateStatus, 0);
});

test('listing by reference returns every reservation of that reference', async () => {
  const store = createReservationStore([
    reservationOf('RSV-1', 'SALE-9', 1),
    reservationOf('RSV-2', 'SALE-9', 2, 'released'),
    reservationOf('RSV-3', 'SALE-9', 3, 'consumed'),
    reservationOf('RSV-4', 'SALE-8', 4),
  ]);

  const found = await ReservationQueries.listByReference(store.reader, '  SALE-9  ');

  assert.deepEqual(
    found.map((reservation) => reservation.id.value).sort(),
    ['RSV-1', 'RSV-2', 'RSV-3'],
  );
  assert.deepEqual(store.calls, {
    findById: 0,
    findActiveFor: 0,
    findByReference: 1,
    insert: 0,
    updateStatus: 0,
  });
});

test('listing by a blank reference fails before the port is asked', async () => {
  const store = createReservationStore();

  await assert.rejects(
    () => ReservationQueries.listByReference(store.reader, '   '),
    (error) => error instanceof ReservationError && error.name === 'InvalidReservationReferenceError',
  );
  assert.equal(store.calls.findByReference, 0);
});

test('repeating a reservation answers the stored one even when the available no longer covers it', async () => {
  const stocks = createStockReader([stockOf(null, 5)]);
  const store = createReservationStore([]);
  const dto = {
    id: 'RSV-1',
    articleId: 'ART-1',
    warehouseId: 'WH-1',
    quantity: 5,
    reference: 'SALE-9',
  };

  const first = await ReservationCommands.reserve(stocks.reader, store.reader, store.writer, dto);
  // El reintento llega cuando la primera reserva ya comprometio toda la existencia.
  const second = await ReservationCommands.reserve(stocks.reader, store.reader, store.writer, dto);

  assert.equal(second.id.value, first.id.value);
  assert.equal(second.status, 'active');
  assert.deepEqual(store.calls, {
    findById: 2,
    findActiveFor: 1,
    findByReference: 0,
    insert: 1,
    updateStatus: 0,
  });
});

test('consuming or releasing twice answers true both times', async () => {
  const store = createReservationStore([reservationOf('RSV-1', 'SALE-9', 3)]);

  assert.equal(await ReservationCommands.consume(store.reader, store.writer, 'RSV-1'), true);
  assert.equal(await ReservationCommands.consume(store.reader, store.writer, 'RSV-1'), true);
  await assert.rejects(
    () => ReservationCommands.release(store.reader, store.writer, 'RSV-1'),
    (error) =>
      error instanceof ReservationError && error.name === 'InvalidReservationTransitionError',
  );
  assert.equal((await ReservationQueries.get(store.reader, 'RSV-1')).status, 'consumed');
  // El segundo consume no vuelve a escribir: ya estaba en el estado pedido.
  assert.equal(store.calls.updateStatus, 1);
});
