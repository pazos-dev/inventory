import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { CompanyId, Movement } from '@pazos-dev/inventory-core';

import { InventoryDb, PgMovementWriter, PgSession, SystemRebuildRequiredError } from '../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from './support/database.mjs';
import { seedLocation, seedWarehouse } from './support/seed.mjs';

const pool = createPool();
// Tres empresas con el mismo almacen y la misma ubicacion: lo unico que las separa es la empresa.
const ALFA = new CompanyId('rebuild-all-alfa');
const BETA = new CompanyId('rebuild-all-beta');
const GAMMA = new CompanyId('rebuild-all-gamma');

after(async () => {
  await pool.end();
});

const occurredAt = new Date('2026-01-15T10:00:00.000Z');

async function seedCompany(company) {
  await seedWarehouse(pool, company, 'WH-1', 'Central');
  await seedLocation(pool, company, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['A', '1'],
    code: 'LOC-1',
  });
}

/** Un movimiento de entrada, que es lo unico que produce la existencia de la empresa. */
async function register(company, id, quantity) {
  await new PgMovementWriter(new PgSession(pool, company, TEST_APPLICATION_ROLE)).insert(
    new Movement({
      id,
      articleId: 'ART-1',
      reason: 'purchase',
      originWarehouseId: null,
      destinationWarehouseId: 'WH-1',
      destinationLotId: 'LOT-1',
      destinationLocationId: 'LOC-1',
      quantity,
      occurredAt,
    }),
  );
}

/**
 * Una existencia guardada que el historial no produce con esa cantidad.
 *
 * Va por SQL y no por el puerto a proposito: la prueba necesita una proyeccion que no coincida con el
 * historial, y el unico camino que escribe existencias es el que la reconstruccion reemplaza.
 */
async function staleStock(company, quantity) {
  await pool.query(
    'insert into stock (company_id, article_id, warehouse_id, lot_id, location_id, quantity) ' +
      "values ($1, 'ART-1', 'WH-1', 'LOT-1', 'LOC-1', $2)",
    [company.value, quantity],
  );
}

async function storedStocks() {
  const { rows } = await pool.query('select company_id, quantity from stock order by company_id');

  return rows.map((row) => `${row.company_id}|${row.quantity}`);
}

test('a system rebuild rebuilds every company that has a warehouse and no other', async () => {
  await resetDatabase(pool);

  for (const company of [ALFA, BETA, GAMMA]) {
    await seedCompany(company);
  }

  await register(ALFA, 'MOV-ALFA', 5);
  await register(BETA, 'MOV-BETA', 3);
  // GAMMA tiene almacen y ninguna historia: su proyeccion tiene que quedar vacia, no intacta.

  await staleStock(ALFA, 99);
  await staleStock(BETA, 2);
  await staleStock(GAMMA, 42);

  const summaries = await InventoryDb.fromPoolSystem(pool).rebuildAll();

  // Las empresas se enumeran del almacen y en orden: son exactamente las que hay, ni una mas.
  assert.deepEqual(
    summaries.map((summary) => summary.company.value),
    [ALFA.value, BETA.value, GAMMA.value],
  );
  assert.deepEqual(
    summaries.map((summary) => summary.movements),
    [1, 1, 0],
  );
  assert.deepEqual(
    summaries.map((summary) => summary.stocks),
    [1, 1, 0],
  );

  // Cada empresa quedo con lo que su historial produce: ALFA corregida, BETA con su cantidad y GAMMA
  // vacia. La existencia de BETA sobrevive a la reconstruccion de ALFA, que es la que se escribe antes.
  assert.deepEqual(await storedStocks(), [`${ALFA.value}|5`, `${BETA.value}|3`]);
});

test('a system rebuild with no company left reads nothing', async () => {
  await resetDatabase(pool);

  const summaries = await InventoryDb.fromPoolSystem(pool).rebuildAll();

  assert.deepEqual(summaries, []);
});

test('a facade scoped to one company refuses to rebuild every company', async () => {
  await resetDatabase(pool);
  await seedCompany(ALFA);
  await register(ALFA, 'MOV-ALFA', 5);
  await staleStock(ALFA, 99);

  // Una instancia acotada no puede reescribir filas que no son suyas: la reconstruccion global es de
  // la fachada de sistema, y el pedido falla en vez de hacerlo a medias.
  await assert.rejects(
    InventoryDb.fromPool(pool, ALFA.value, { applicationRole: TEST_APPLICATION_ROLE }).rebuildAll(),
    SystemRebuildRequiredError,
  );
  assert.deepEqual(await storedStocks(), [`${ALFA.value}|99`]);
});

test('a system facade cannot ask for the rebuild of one company', async () => {
  await resetDatabase(pool);
  await seedCompany(ALFA);
  await register(ALFA, 'MOV-ALFA', 5);

  // Las dependencias de la reconstruccion son de la instancia: en una de sistema no hay empresa, y
  // decir cual es el trabajo de `rebuildAll`, que las enumera. No hay puerta para una empresa ajena.
  assert.throws(
    () => InventoryDb.fromPoolSystem(pool).stockRebuildDependencies(),
    /this connection has no company scope/,
  );
});
