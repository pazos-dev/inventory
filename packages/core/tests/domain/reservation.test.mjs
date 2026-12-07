import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  ArticleIdError,
  DomainError,
  Quantity,
  RESERVATION_STATUSES,
  RESERVATION_TRANSITIONS,
  Reservation,
  ReservationError,
  ReservationId,
  WarehouseError,
  WarehouseId,
} from '../../dist/index.js';

const dto = {
  id: ' RSV-1 ',
  articleId: ' ART-1 ',
  warehouseId: ' WH-1 ',
  lotId: null,
  locationId: null,
  quantity: 3,
  reference: '  SALE-9  ',
  expiresAt: null,
};

const at = (iso) => new Date(iso);

test('a reservation is an object built from its dto', () => {
  const reservation = new Reservation(dto);

  assert.ok(reservation instanceof Reservation);
  assert.ok(reservation.id instanceof ReservationId);
  assert.equal(reservation.id.value, 'RSV-1');
  assert.ok(reservation.articleId instanceof ArticleId);
  assert.equal(reservation.articleId.value, 'ART-1');
  assert.ok(reservation.warehouseId instanceof WarehouseId);
  assert.equal(reservation.warehouseId.value, 'WH-1');
  assert.ok(reservation.quantity instanceof Quantity);
  assert.equal(reservation.quantity.value, 3);
  assert.equal(reservation.reference, 'SALE-9');
  assert.equal(reservation.expiresAt, null);
});

test('a new reservation is active', () => {
  const reservation = new Reservation(dto);

  assert.equal(reservation.status, 'active');
});

test('a reservation and its identity are frozen', () => {
  const reservation = new Reservation(dto);

  assert.ok(Object.isFrozen(reservation));
  assert.ok(Object.isFrozen(reservation.id));
  assert.throws(() => {
    reservation.status = 'consumed';
  }, TypeError);
});

test('two reservations with the same identity are equal', () => {
  const reservation = new Reservation(dto);

  assert.equal(reservation.equals(new Reservation({ ...dto, quantity: 9 })), true);
  assert.equal(reservation.equals(new Reservation({ ...dto, id: 'RSV-2' })), false);
});

test('a reservation accepts an absent lot and location as "any lot" and "any location"', () => {
  const withoutKeys = new Reservation(dto);
  const withNulls = new Reservation({ ...dto, lotId: null, locationId: null });

  assert.equal(withoutKeys.lotId, null);
  assert.equal(withoutKeys.locationId, null);
  assert.equal(withoutKeys.equals(withNulls), true);
});

test('a reservation keeps the lot and location it is given', () => {
  const reservation = new Reservation({ ...dto, lotId: ' LOT-1 ', locationId: ' LOC-1 ' });

  assert.equal(reservation.lotId.value, 'LOT-1');
  assert.equal(reservation.locationId.value, 'LOC-1');
  // Igualdad por identidad: el lote y la ubicacion pueden diferir, el id no.
  assert.equal(reservation.equals(new Reservation(dto)), true);
  assert.equal(
    reservation.equals(new Reservation({ ...dto, id: 'RSV-2', lotId: 'LOT-1' })),
    false,
  );
});

test('a reservation rejects a zero or negative quantity', () => {
  for (const quantity of [0, -1]) {
    assert.throws(
      () => new Reservation({ ...dto, quantity }),
      (error) =>
        error instanceof ReservationError &&
        error instanceof DomainError &&
        error.name === 'InvalidReservationQuantityError',
    );
  }
});

test('a reservation rejects an invalid identity', () => {
  assert.throws(
    () => new Reservation({ ...dto, id: '   ' }),
    (error) => error instanceof ReservationError && error.name === 'InvalidReservationIdError',
  );
  // La identidad del articulo y la del almacen son de sus propios objetos de valor.
  assert.throws(
    () => new Reservation({ ...dto, articleId: ' ' }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
  assert.throws(
    () => new Reservation({ ...dto, warehouseId: '' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('a reservation rejects a blank reference and trims a present one', () => {
  assert.throws(
    () => new Reservation({ ...dto, reference: '   ' }),
    (error) => error instanceof ReservationError && error.name === 'InvalidReservationReferenceError',
  );
  assert.equal(new Reservation({ ...dto, reference: ' WO-77 ' }).reference, 'WO-77');
});

test('a reservation rejects an invalid expiry date', () => {
  assert.throws(
    () => new Reservation({ ...dto, expiresAt: new Date('not a date') }),
    (error) => error instanceof ReservationError && error.name === 'InvalidReservationExpiresAtError',
  );
});

test('a reservation without expiry never reports itself as expired', () => {
  const reservation = new Reservation(dto);

  assert.equal(reservation.isExpiredAt(at('2026-01-01T00:00:00.000Z')), false);
});

test('a reservation is expired from its deadline on', () => {
  const reservation = new Reservation({ ...dto, expiresAt: at('2026-01-10T00:00:00.000Z') });

  assert.equal(reservation.isExpiredAt(at('2026-01-09T23:59:59.000Z')), false);
  assert.equal(reservation.isExpiredAt(at('2026-01-10T00:00:00.000Z')), true);
  assert.equal(reservation.isExpiredAt(at('2026-01-11T00:00:00.000Z')), true);
});

test('the status vocabulary and the allowed transitions are data', () => {
  assert.deepEqual([...RESERVATION_STATUSES].sort(), ['active', 'consumed', 'expired', 'released']);
  assert.deepEqual([...RESERVATION_TRANSITIONS.active], ['consumed', 'released', 'expired']);
  assert.deepEqual([...RESERVATION_TRANSITIONS.consumed], []);
  assert.deepEqual([...RESERVATION_TRANSITIONS.released], []);
  assert.deepEqual([...RESERVATION_TRANSITIONS.expired], []);
});

test('a stored status is rehydrated without moving the reservation', () => {
  const stored = new Reservation(dto, 'consumed');

  assert.equal(stored.status, 'consumed');
  // Leer una reserva consumida no es moverla: sigue siendo un estado final.
  assert.throws(
    () => stored.withStatus('released'),
    (error) =>
      error instanceof ReservationError && error.name === 'InvalidReservationTransitionError',
  );
});

test('a stored status outside the vocabulary is rejected', () => {
  assert.throws(
    () => new Reservation(dto, 'cancelled'),
    (error) => error instanceof ReservationError && error.name === 'InvalidReservationStatusError',
  );
});

test('an active reservation moves to each allowed status without mutating itself', () => {
  const active = new Reservation(dto);

  for (const status of RESERVATION_TRANSITIONS.active) {
    const moved = active.withStatus(status);

    assert.equal(moved.status, status);
    assert.ok(Object.isFrozen(moved));
    assert.equal(moved.equals(active), true);
    assert.equal(active.status, 'active');
  }
});

test('a reservation never goes back to active', () => {
  for (const status of ['consumed', 'released', 'expired']) {
    const terminal = new Reservation(dto).withStatus(status);

    assert.throws(
      () => terminal.withStatus('active'),
      (error) =>
        error instanceof ReservationError &&
        error.name === 'InvalidReservationTransitionError' &&
        error.message.includes(status),
    );
  }
});

test('a reservation rejects every transition outside the allowed ones', () => {
  const rejected = [
    ['active', 'active'],
    ['consumed', 'released'],
    ['consumed', 'expired'],
    ['released', 'consumed'],
    ['released', 'expired'],
    ['expired', 'consumed'],
    ['expired', 'released'],
  ];

  for (const [from, to] of rejected) {
    const reservation = from === 'active' ? new Reservation(dto) : new Reservation(dto).withStatus(from);

    assert.throws(
      () => reservation.withStatus(to),
      (error) =>
        error instanceof ReservationError && error.name === 'InvalidReservationTransitionError',
    );
    assert.equal(reservation.status, from);
  }
});
