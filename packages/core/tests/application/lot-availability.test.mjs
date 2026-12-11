import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  AvailabilityQueries,
  LotAvailabilityQueries,
  LotId,
  Quantity,
  Reservation,
  Stock,
  WarehouseId,
  lotIdentity,
} from '../../dist/index.js';

const article = 'ART-1';
const first = 'WH-1';

// En una reserva, la ausencia de lote es «cualquiera»; en una existencia es la que no tiene lote.
const anyLot = null;
const noLot = null;

function stock(lotId, quantity, locationId = null) {
  return new Stock({ articleId: article, warehouseId: first, lotId, locationId, quantity });
}

function reservationOf(id, quantity, { lotId = anyLot, locationId = null, status = 'active' } = {}) {
  return new Reservation(
    {
      id,
      articleId: article,
      warehouseId: first,
      lotId,
      locationId,
      quantity,
      reference: `REF-${id}`,
      expiresAt: null,
    },
    status,
  );
}

function pairOf() {
  return { articleId: article, warehouseId: first };
}

/** El orden de ingreso se siembra por lote: la identidad la arma el mismo ayudante del motor. */
function arrivalOf(lotId, seq) {
  const identity = lotIdentity(
    new ArticleId(article),
    new WarehouseId(first),
    lotId === null ? null : new LotId(lotId),
  );

  return [identity, seq];
}

/** Doble del lector de existencias: solo responde por par, que es lo unico que la consulta le pide. */
function createStockReader(initial = []) {
  const stocks = [...initial];
  const calls = { findByPairs: 0 };

  return {
    reader: {
      findByPairs: async (pairs) => {
        calls.findByPairs += 1;
        return stocks.filter((item) =>
          pairs.some(
            (pair) =>
              item.articleId.value === pair.articleId.value &&
              item.warehouseId.value === pair.warehouseId.value,
          ),
        );
      },
    },
    calls,
  };
}

/** Doble del lector de reservas: cumple el puerto —activas, y vencidas solo si se piden— y cuenta. */
function createReservationReader(initial = []) {
  const reservations = [...initial];
  const calls = { findActiveFor: 0 };

  return {
    reader: {
      findActiveFor: async (pairs, options) => {
        calls.findActiveFor += 1;
        const counted = options?.includeExpired === true ? ['active', 'expired'] : ['active'];

        return reservations.filter(
          (reservation) =>
            counted.includes(reservation.status) &&
            pairs.some(
              (pair) =>
                reservation.articleId.value === pair.articleId.value &&
                reservation.warehouseId.value === pair.warehouseId.value,
            ),
        );
      },
    },
    calls,
  };
}

/** Doble del orden de ingreso: responde solo las identidades que el historial tiene y cuenta. */
function createArrivalReader(entries = new Map()) {
  const calls = { firstEntryOrder: 0 };

  return {
    reader: {
      firstEntryOrder: async (keys) => {
        calls.firstEntryOrder += 1;
        const answer = new Map();

        for (const key of keys) {
          const identity = lotIdentity(key.articleId, key.warehouseId, key.lotId);
          const seq = entries.get(identity);

          if (seq !== undefined) {
            answer.set(identity, seq);
          }
        }

        return answer;
      },
    },
    calls,
  };
}

/** La consulta armada con los tres dobles: cada caso decide que se lee. */
function lotAvailabilityOf(stocks = [], reservations = [], entries = new Map()) {
  const stockReader = createStockReader(stocks);
  const reservationReader = createReservationReader(reservations);
  const arrivalReader = createArrivalReader(entries);

  return {
    queries: new LotAvailabilityQueries(
      stockReader.reader,
      reservationReader.reader,
      arrivalReader.reader,
    ),
    stockReader,
    reservationReader,
    arrivalReader,
  };
}

/** Una entrada por lote, resumida: lote, fisica, comprometida y disponible. */
function summary(levels) {
  return levels.lots.map((entry) => [
    entry.lotId?.value ?? null,
    entry.physical.value,
    entry.reserved.value,
    entry.available.value,
  ]);
}

test('the committed quantity without a lot takes the oldest lot first and spills into the next', async () => {
  const { queries } = lotAvailabilityOf(
    [stock('LOT-OLD', 5), stock('LOT-NEW', 5)],
    [reservationOf('RSV-ANY', 7)],
    new Map([arrivalOf('LOT-OLD', 1), arrivalOf('LOT-NEW', 2)]),
  );

  const levels = await queries.byPair(pairOf());

  // El mas viejo se lleva lo que entra en su fisica y el resto pasa al siguiente.
  assert.deepEqual(summary(levels), [
    ['LOT-OLD', 5, 5, 0],
    ['LOT-NEW', 5, 2, 3],
  ]);
  assert.equal(levels.physical.value, 10);
  assert.equal(levels.reserved.value, 7);
  assert.equal(levels.available.value, 3);
});

test('a reservation that names a lot binds to that lot whatever its location', async () => {
  const { queries } = lotAvailabilityOf(
    // El mismo lote en dos ubicaciones es una sola identidad para el reparto: el lote es identidad,
    // la ubicacion es donde esta.
    [stock('LOT-OLD', 5, 'LOC-1'), stock('LOT-OLD', 5, 'LOC-2'), stock('LOT-NEW', 5)],
    // La reserva nombra una ubicacion que no guarda ese lote: igual se imputa al lote.
    [reservationOf('RSV-LOTED', 4, { lotId: 'LOT-NEW', locationId: 'LOC-9' })],
    new Map([arrivalOf('LOT-OLD', 1), arrivalOf('LOT-NEW', 2)]),
  );

  const levels = await queries.byPair(pairOf());

  assert.deepEqual(summary(levels), [
    ['LOT-OLD', 10, 0, 10],
    ['LOT-NEW', 5, 4, 1],
  ]);
});

test('a reservation that names a lot the pair has no stock of still binds to that lot', async () => {
  const { queries } = lotAvailabilityOf(
    [stock('LOT-OLD', 5)],
    [reservationOf('RSV-LOTED', 3, { lotId: 'LOT-MISSING' })],
    new Map([arrivalOf('LOT-OLD', 1)]),
  );

  const levels = await queries.byPair(pairOf());

  // El lote elegido no tiene fisica ni historial, pero lo comprometido es suyo: va al final y el par
  // lo cuenta igual, asi la suma de las entradas sigue siendo el total.
  assert.deepEqual(summary(levels), [
    ['LOT-OLD', 5, 0, 5],
    ['LOT-MISSING', 0, 3, 0],
  ]);
  assert.equal(levels.reserved.value, 3);
  assert.equal(levels.available.value, 2);
});

test('a reservation that names no lot goes through the fifo walk', async () => {
  const { queries } = lotAvailabilityOf(
    [stock('LOT-OLD', 3), stock('LOT-NEW', 6)],
    // Con ubicacion y sin lote sigue siendo «cualquiera»: la ubicacion no imputa, el lote si.
    [reservationOf('RSV-ANY', 4, { lotId: anyLot, locationId: 'LOC-1' })],
    new Map([arrivalOf('LOT-OLD', 1), arrivalOf('LOT-NEW', 2)]),
  );

  const levels = await queries.byPair(pairOf());

  assert.deepEqual(summary(levels), [
    ['LOT-OLD', 3, 3, 0],
    ['LOT-NEW', 6, 1, 5],
  ]);
});

test('committed quantity beyond every lot keeps the pair total and clamps each lot available', async () => {
  const { queries } = lotAvailabilityOf(
    [stock('LOT-OLD', 2), stock('LOT-NEW', 3)],
    [reservationOf('RSV-ANY', 9)],
    new Map([arrivalOf('LOT-OLD', 1), arrivalOf('LOT-NEW', 2)]),
  );

  const levels = await queries.byPair(pairOf());

  assert.ok(levels.available instanceof Quantity);
  // Cada lote se lleva su fisica y su disponible se recorta en cero; lo que no entra en ningun lote
  // no se le inventa a un lote: queda como la parte sin lote del par.
  assert.deepEqual(summary(levels), [
    ['LOT-OLD', 2, 2, 0],
    ['LOT-NEW', 3, 3, 0],
    [null, 0, 4, 0],
  ]);
  assert.equal(levels.physical.value, 5);
  // Lo comprometido se informa tal cual, aunque supere: solo la disponible se recorta.
  assert.equal(levels.reserved.value, 9);
  assert.equal(levels.available.value, 0);
});

test('a lot the history does not have sorts after every lot that has one', async () => {
  const { queries } = lotAvailabilityOf(
    [stock('LOT-ZULU', 4), stock('LOT-KNOWN', 4), stock('LOT-ALFA', 4)],
    [reservationOf('RSV-ANY', 5)],
    // Solo uno tiene llegada; los otros dos no pueden probar que sean mas viejos.
    new Map([arrivalOf('LOT-KNOWN', 7)]),
  );

  const levels = await queries.byPair(pairOf());

  // El de llegada va primero y los sin historial despues, desempatados por el id para que dos
  // corridas den el mismo orden.
  assert.deepEqual(summary(levels), [
    ['LOT-KNOWN', 4, 4, 0],
    ['LOT-ALFA', 4, 1, 3],
    ['LOT-ZULU', 4, 0, 4],
  ]);
});

test('stock without a lot is its own entry and takes its place in the arrival order', async () => {
  const { queries } = lotAvailabilityOf(
    [stock('LOT-OLD', 2), stock(noLot, 4), stock('LOT-NEW', 6)],
    [reservationOf('RSV-ANY', 8)],
    new Map([arrivalOf('LOT-OLD', 1), arrivalOf(noLot, 2), arrivalOf('LOT-NEW', 3)]),
  );

  const levels = await queries.byPair(pairOf());

  // La existencia sin lote se informa aparte y participa del reparto en su lugar del orden.
  assert.deepEqual(summary(levels), [
    ['LOT-OLD', 2, 2, 0],
    [null, 4, 4, 0],
    ['LOT-NEW', 6, 2, 4],
  ]);
});

test('the entries add up to the pair numbers AvailabilityQueries reports', async () => {
  const stocks = [stock('LOT-OLD', 5, 'LOC-1'), stock(noLot, 3), stock('LOT-NEW', 4, 'LOC-2')];
  const reservations = [
    reservationOf('RSV-LOTED', 2, { lotId: 'LOT-NEW', locationId: 'LOC-2' }),
    reservationOf('RSV-ANY', 4, { locationId: 'LOC-1' }),
  ];
  const entries = new Map([
    arrivalOf('LOT-OLD', 1),
    arrivalOf(noLot, 2),
    arrivalOf('LOT-NEW', 3),
  ]);
  const stockReader = createStockReader(stocks);
  const reservationReader = createReservationReader(reservations);
  const arrivalReader = createArrivalReader(entries);

  const levels = await new LotAvailabilityQueries(
    stockReader.reader,
    reservationReader.reader,
    arrivalReader.reader,
  ).byPair(pairOf());
  const pair = await new AvailabilityQueries(
    stockReader.reader,
    reservationReader.reader,
  ).byPair(pairOf());

  const sum = (field) => levels.lots.reduce((total, entry) => total + entry[field].value, 0);

  assert.equal(sum('physical'), pair.physical.value);
  assert.equal(sum('reserved'), pair.reserved.value);
  assert.deepEqual(
    [levels.physical.value, levels.reserved.value, levels.available.value],
    [pair.physical.value, pair.reserved.value, pair.available.value],
  );
  assert.deepEqual([sum('physical'), sum('reserved')], [12, 6]);
  // Una lectura por puerto y una sola del orden de ingreso, para el par que se pidio.
  assert.deepEqual(stockReader.calls, { findByPairs: 2 });
  assert.deepEqual(reservationReader.calls, { findActiveFor: 2 });
  assert.deepEqual(arrivalReader.calls, { firstEntryOrder: 1 });
});

test('the FIFO leaves out what a named reservation already took from the same lot', async () => {
  const { queries } = lotAvailabilityOf(
    [stock('LOT-1', 5), stock('LOT-2', 10)],
    [reservationOf('RSV-NAMED', 4, { lotId: 'LOT-1' }), reservationOf('RSV-ANY', 3)],
    new Map([arrivalOf('LOT-1', 1), arrivalOf('LOT-2', 2)]),
  );

  const levels = await queries.byPair(pairOf());

  // LOT-1 ya tenia 4 comprometidos por una reserva que lo nombra: al FIFO le quedaba 1 libre, y los 2
  // que sobran caen en LOT-2. Si el FIFO tomara la fisica entera del lote, LOT-1 quedaria comprometido
  // por encima de lo que tiene y el sobrante no llegaria al lote nuevo.
  assert.deepEqual(summary(levels), [
    ['LOT-1', 5, 5, 0],
    ['LOT-2', 10, 2, 8],
  ]);
});
