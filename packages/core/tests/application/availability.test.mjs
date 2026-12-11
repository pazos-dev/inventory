import assert from 'node:assert/strict';
import test from 'node:test';

import { AvailabilityQueries, Quantity, Reservation, Stock } from '../../dist/index.js';

const article = 'ART-1';
const otherArticle = 'ART-2';
const first = 'WH-1';
const second = 'WH-2';

// En una reserva, la ausencia de lote o de ubicacion significa «cualquiera»: compromete el par.
const anyLot = null;
const anyLocation = null;

// En una existencia son una identidad concreta —la que no tiene lote, la que no esta ubicada—, y no un
// comodin: por eso no comparten nombre con las de arriba.
const noLot = null;
const noLocation = null;

function stock(lotId, quantity, locationId = null, warehouseId = first, articleId = article) {
  return new Stock({ articleId, warehouseId, lotId, locationId, quantity });
}

function reservationOf(id, quantity, { lotId = anyLot, locationId = anyLocation, status = 'active' } = {}) {
  return new Reservation({
    id,
    articleId: article,
    warehouseId: first,
    lotId,
    locationId,
    quantity,
    reference: `REF-${id}`,
    expiresAt: null,
  }, status);
}

function pairOf(warehouseId = first) {
  return { articleId: article, warehouseId };
}

function keyOf(lotId = noLot, locationId = noLocation) {
  return { ...pairOf(), lotId, locationId };
}

/**
 * Doble del lector de existencias: responde por clave y por par, y anota cada lectura con lo que le
 * pidieron. Sin filas no hay respuesta, que es lo que el puerto promete.
 */
function createStockReader(initial = [], onRead = () => {}) {
  const stocks = [...initial];
  const calls = { findMany: 0, findByPairs: 0 };
  let keys = [];
  let pairs = [];

  return {
    reader: {
      findMany: async (asked) => {
        calls.findMany += 1;
        keys = asked;
        onRead();
        return stocks.filter((item) =>
          asked.some(
            (key) =>
              item.articleId.value === key.articleId.value &&
              item.warehouseId.value === key.warehouseId.value &&
              (item.lotId?.value ?? null) === (key.lotId?.value ?? null) &&
              (item.locationId?.value ?? null) === (key.locationId?.value ?? null),
          ),
        );
      },
      findByPairs: async (asked) => {
        calls.findByPairs += 1;
        pairs = asked;
        onRead();
        return stocks.filter((item) =>
          asked.some(
            (pair) =>
              item.articleId.value === pair.articleId.value &&
              item.warehouseId.value === pair.warehouseId.value,
          ),
        );
      },
    },
    calls,
    keys: () => keys,
    pairs: () => pairs,
  };
}

/** Doble del lector de reservas: cumple el puerto —activas, y vencidas solo si se piden— y cuenta. */
function createReservationReader(initial = []) {
  const reservations = [...initial];
  const calls = { findActiveFor: 0 };
  let asked = [];
  let options;

  return {
    reader: {
      findActiveFor: async (pairs, readOptions) => {
        calls.findActiveFor += 1;
        asked = pairs;
        options = readOptions;
        const counted = readOptions?.includeExpired === true ? ['active', 'expired'] : ['active'];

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
    asked: () => asked,
    options: () => options,
  };
}

function availabilityOf(stocks = [], reservations = []) {
  const stockReader = createStockReader(stocks);
  const reservationReader = createReservationReader(reservations);

  return {
    queries: new AvailabilityQueries(stockReader.reader, reservationReader.reader),
    stockReader,
    reservationReader,
  };
}

test('exact availability subtracts only the reservations that name its lot and its location', async () => {
  const { queries } = availabilityOf(
    [stock('LOT-1', 10, 'LOC-1')],
    [
      reservationOf('RSV-EXACT', 3, { lotId: 'LOT-1', locationId: 'LOC-1' }),
      // Sin ubicacion y sin lote es «cualquiera»: no se imputa a una existencia concreta.
      reservationOf('RSV-ANY-LOT', 4, { lotId: 'LOT-1' }),
      reservationOf('RSV-ANY-LOCATION', 5, { locationId: 'LOC-1' }),
      reservationOf('RSV-OTHER-LOT', 6, { lotId: 'LOT-2', locationId: 'LOC-1' }),
    ],
  );

  const available = await queries.exact(keyOf('LOT-1', 'LOC-1'));

  assert.ok(available.physical instanceof Quantity);
  assert.ok(available.reserved instanceof Quantity);
  assert.ok(available.available instanceof Quantity);
  assert.equal(available.physical.value, 10);
  assert.equal(available.reserved.value, 3);
  assert.equal(available.available.value, 7);
});

test('exact availability never reports a negative available quantity', async () => {
  const { queries } = availabilityOf(
    [stock('LOT-1', 2, 'LOC-1')],
    [reservationOf('RSV-1', 5, { lotId: 'LOT-1', locationId: 'LOC-1' })],
  );

  const available = await queries.exact(keyOf('LOT-1', 'LOC-1'));

  // Lo comprometido se informa tal cual, aunque supere: solo lo disponible se recorta.
  assert.equal(available.reserved.value, 5);
  assert.equal(available.available.value, 0);
});

test('pair availability subtracts every reservation of the pair across lots and locations', async () => {
  const { queries } = availabilityOf(
    [stock(noLot, 5), stock('LOT-1', 7, 'LOC-1'), stock('LOT-2', 11, 'LOC-2')],
    [
      reservationOf('RSV-LOTED', 3, { lotId: 'LOT-1', locationId: 'LOC-1' }),
      reservationOf('RSV-ANY-LOT', 4, { lotId: anyLot, locationId: 'LOC-2' }),
      reservationOf('RSV-ANY-LOCATION', 6, { lotId: 'LOT-2', locationId: anyLocation }),
    ],
  );

  const available = await queries.byPair(pairOf());

  assert.equal(available.physical.value, 23);
  assert.equal(available.reserved.value, 13);
  assert.equal(available.available.value, 10);
});

test('availability answers one reservations read per question, whatever the granularity', async () => {
  const { queries, stockReader, reservationReader } = availabilityOf(
    [stock('LOT-1', 10, 'LOC-1')],
    [reservationOf('RSV-EXACT', 3, { lotId: 'LOT-1', locationId: 'LOC-1' })],
  );

  await queries.exact(keyOf('LOT-1', 'LOC-1'));
  await queries.byPair(pairOf());

  // La exacta filtra la lectura del par: no hay un segundo viaje por la misma pregunta.
  assert.deepEqual(stockReader.calls, { findMany: 1, findByPairs: 1 });
  assert.deepEqual(reservationReader.calls, { findActiveFor: 2 });
});

test('availability ignores the expired reservations unless the flag asks to count them', async () => {
  const { queries, reservationReader } = availabilityOf(
    [stock('LOT-1', 10, 'LOC-1')],
    [
      reservationOf('RSV-ACTIVE', 3, { lotId: 'LOT-1', locationId: 'LOC-1' }),
      reservationOf('RSV-EXPIRED', 4, { lotId: 'LOT-1', locationId: 'LOC-1', status: 'expired' }),
    ],
  );

  const exactByDefault = await queries.exact(keyOf('LOT-1', 'LOC-1'));
  const pairByDefault = await queries.byPair(pairOf());
  const exactWithExpired = await queries.exact(keyOf('LOT-1', 'LOC-1'), { includeExpired: true });
  const pairWithExpired = await queries.byPair(pairOf(), { includeExpired: true });

  assert.equal(exactByDefault.reserved.value, 3);
  assert.equal(pairByDefault.reserved.value, 3);
  assert.equal(exactWithExpired.reserved.value, 7);
  assert.equal(pairWithExpired.reserved.value, 7);
  assert.equal(pairWithExpired.available.value, 3);
  // La bandera viaja al puerto: el motor no vuelve a leer para decidir el vencimiento.
  assert.equal(reservationReader.options()?.includeExpired, true);
  assert.deepEqual(reservationReader.calls, { findActiveFor: 4 });
});

test('a key without a stock row answers zero physical with the committed quantity as it is', async () => {
  const { queries } = availabilityOf(
    [stock('LOT-1', 10, 'LOC-1')],
    [reservationOf('RSV-ELSEWHERE', 4, { lotId: 'LOT-2', locationId: 'LOC-2' })],
  );

  const available = await queries.exact(keyOf('LOT-2', 'LOC-2'));

  assert.equal(available.physical.value, 0);
  assert.equal(available.reserved.value, 4);
  assert.equal(available.available.value, 0);
});

test('byPair captures the pair before the first read, so a caller cannot split the two reads', async () => {
  // El pedido cambia mientras la lectura de existencias esta en vuelo: las dos lecturas tienen que
  // hablar del par que se pidio. Si el motor reconstruyera el par despues del `await`, pediria las
  // reservas de otro par y no veria ninguna.
  const input = pairOf();
  const stockReader = createStockReader([stock('LOT-1', 10, 'LOC-1')], () => {
    input.articleId = otherArticle;
    input.warehouseId = second;
  });
  const reservationReader = createReservationReader([
    reservationOf('RSV-1', 3, { lotId: 'LOT-1', locationId: 'LOC-1' }),
  ]);

  const available = await new AvailabilityQueries(
    stockReader.reader,
    reservationReader.reader,
  ).byPair(input);

  assert.equal(available.physical.value, 10);
  assert.equal(available.reserved.value, 3);
  assert.equal(available.available.value, 7);
});

test('exact captures the pair before the first read, so a caller cannot split the two reads', async () => {
  const input = keyOf('LOT-1', 'LOC-1');
  const stockReader = createStockReader([stock('LOT-1', 10, 'LOC-1')], () => {
    input.articleId = otherArticle;
    input.warehouseId = second;
  });
  const reservationReader = createReservationReader([
    reservationOf('RSV-1', 3, { lotId: 'LOT-1', locationId: 'LOC-1' }),
  ]);

  const available = await new AvailabilityQueries(
    stockReader.reader,
    reservationReader.reader,
  ).exact(input);

  assert.equal(available.physical.value, 10);
  assert.equal(available.reserved.value, 3);
  assert.equal(available.available.value, 7);
});

test('availability asks only for the pair it was given, never the whole warehouse', async () => {  const { queries, stockReader, reservationReader } = availabilityOf(
    [
      stock(noLot, 5, noLocation, first),
      stock(noLot, 9, noLocation, second),
      stock(null, 7, null, first, otherArticle),
    ],
    [],
  );

  const available = await queries.byPair(pairOf(second));

  assert.equal(available.physical.value, 9);
  assert.deepEqual(
    stockReader.pairs().map((one) => [one.articleId.value, one.warehouseId.value]),
    [[article, second]],
  );
  assert.deepEqual(
    reservationReader.asked().map((one) => [one.articleId.value, one.warehouseId.value]),
    [[article, second]],
  );
});
