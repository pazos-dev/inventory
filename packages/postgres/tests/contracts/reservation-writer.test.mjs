import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { CompanyId, Reservation } from '@pazos-dev/inventory-core';
import { reservationWriterContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import { PgReservationReader, PgReservationWriter } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('reservation-writer-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);

after(async () => {
  await pool.end();
});

// El contrato arma un arnes nuevo por caso: ahi se trunca la base y se siembra el almacen que la
// clave foranea de `reservation` exige.
async function createHarness() {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');

  return {
    writer: new PgReservationWriter(session),
    reader: new PgReservationReader(session),
  };
}

reservationWriterContract({ createHarness });

function reservation(reference) {
  return new Reservation({
    id: 'RSV-1',
    articleId: 'ART-1',
    warehouseId: 'WH-1',
    lotId: null,
    locationId: null,
    quantity: 2,
    reference,
    expiresAt: null,
  });
}

test('two concurrent inserts of the same id leave exactly one stored reservation', async () => {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  const writer = new PgReservationWriter(session);
  const reader = new PgReservationReader(session);

  // Sin lectura previa: el que pierde el choque lo pierde contra el constraint, no contra un select.
  const insertions = await Promise.all([
    writer.insert(reservation('SALE-9')),
    writer.insert(reservation('SALE-10')),
  ]);
  const stored = await reader.findById(reservation('SALE-9').id);
  const first = await reader.findByReference('SALE-9');
  const second = await reader.findByReference('SALE-10');

  assert.deepEqual(
    insertions.map((insertion) => insertion.status).sort().join('|'),
    'idTaken|inserted',
  );
  // Una sola fila guardada, la del alta que gano, y el perdedor la recibio entera.
  assert.equal(first.length + second.length, 1);
  assert.ok(stored !== null);
  assert.equal(
    insertions.find((insertion) => insertion.status === 'idTaken')?.reservation.reference,
    stored.reference,
  );
});
