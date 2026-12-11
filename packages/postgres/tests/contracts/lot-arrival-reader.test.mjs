import { equal } from 'node:assert/strict';
import { after } from 'node:test';

import { CompanyId, Movement } from '@pazos-dev/inventory-core';
import { lotArrivalReaderContract } from '@pazos-dev/inventory-core/contracts';

import { PgLotArrivalReader, PgMovementWriter, PgSession } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('lot-arrival-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const writer = new PgMovementWriter(session);

after(async () => {
  await pool.end();
});

const JANUARY = new Date('2026-01-15T10:00:00.000Z');

// El contrato crea su lector al empezar cada caso: ahi se trunca la base —con `restart identity`, asi
// `recorded_seq` vuelve a empezar— y ningun caso ve el historial que dejo el anterior.
async function createReader() {
  await resetDatabase(pool);
  return new PgLotArrivalReader(session);
}

/**
 * Un ingreso por clave, uno detras de otro: `recorded_seq` sigue el orden del sembrado, que es la
 * historia. La clave repetida son dos movimientos del mismo lote, y el segundo no puede ganarle al
 * primero.
 */
async function seedEntries(_reader, keys) {
  let index = 0;

  for (const key of keys) {
    index += 1;
    // `movement` tiene clave foranea contra `warehouse`: el ingreso necesita su almacen antes.
    await seedWarehouse(pool, COMPANY, key.warehouseId.value);

    const insertion = await writer.insert(
      new Movement({
        id: `MOV-${index}`,
        articleId: key.articleId.value,
        reason: 'purchase',
        originWarehouseId: null,
        destinationWarehouseId: key.warehouseId.value,
        destinationLotId: key.lotId?.value ?? null,
        quantity: 1,
        occurredAt: JANUARY,
      }),
    );

    equal(insertion.status, 'inserted', `the fixture could not store MOV-${index}`);
  }
}

lotArrivalReaderContract({ createReader, seedEntries });
