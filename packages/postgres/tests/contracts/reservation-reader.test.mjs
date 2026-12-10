import { after } from 'node:test';

import { CompanyId } from '@pazos-dev/inventory-core';
import { reservationReaderContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import { PgReservationReader, PgReservationWriter } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('reservation-reader-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const writer = new PgReservationWriter(session);

after(async () => {
  await pool.end();
});

// `reservation` tiene clave foranea contra `warehouse`: los dos pares de la suite necesitan sus
// almacenes antes de escribir una reserva.
async function seedParents() {
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  await seedWarehouse(pool, COMPANY, 'WH-2', 'Norte');
}

// El contrato crea su lector al empezar cada caso: ahi se trunca la base y se siembran los padres,
// asi que ningun caso ve lo que dejo el anterior.
async function createReader() {
  await resetDatabase(pool);
  await seedParents();
  return new PgReservationReader(session);
}

// El lector no escribe: el sembrado pasa por el escritor del mismo adaptador, que guarda cada
// reserva con el estado con el que la suite la armo.
async function seedReservations(_reader, reservations) {
  for (const reservation of reservations) {
    await writer.insert(reservation);
  }
}

reservationReaderContract({ createReader, seedReservations });
