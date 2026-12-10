import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, CompanyId, MovementCommands, WarehouseId } from '@pazos-dev/inventory-core';

import {
  PgMovementReader,
  PgMovementWriter,
  PgSession,
  PgStockRepository,
  PgUnitOfWork,
} from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedLocation, seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('registration-race-contract');

after(async () => {
  await pool.end();
});

const occurredAt = new Date('2026-01-15T10:00:00.000Z');

const pair = { articleId: new ArticleId('ART-1'), warehouseId: new WarehouseId('WH-1') };

// Catalogo de otro modulo: el articulo existe y se sigue por lote, que es lo que el movimiento declara.
const articles = { company: COMPANY, describe: async () => ({ exists: true, lotPolicy: 'required' }) };

// Sin minimos no hay aviso: el registro no vuelve a leer existencias por el minimo.
const minimums = { findMany: async () => [] };

// Ninguna reserva activa: la entrada no compite con lo comprometido.
const reservations = {
  findById: async () => null,
  findActiveFor: async () => [],
  findByReference: async () => [],
};

// El registro solo consume una reserva de su referencia; este hecho no tiene y la escritura no llega.
const reservationWriter = {
  insert: async () => ({ status: 'inserted' }),
  updateStatus: async () => false,
};

// La ubicacion existe en el almacen del efecto: la siembra del fixture la creo.
const locations = {
  existsIn: async (warehouseId, locationId) =>
    `${warehouseId.value}|${locationId.value}` === 'WH-1|LOC-1',
};

/** Los puertos reales del adaptador sobre una sesion propia, mas los cuatro ajenos al inventario. */
function dependencies(session) {
  const stocks = new PgStockRepository(session);
  const movements = new PgMovementWriter(session);

  return {
    stocks,
    movements,
    deps: {
      movements,
      stocks,
      articles,
      minimums,
      reservations,
      reservationWriter,
      locations,
      unitOfWork: new PgUnitOfWork(session),
    },
  };
}

/**
 * Los dos registros cruzan el mismo punto antes de leer la existencia.
 *
 * Sin esa cita previa la carrera depende del azar de dos conexiones y el caso solo perderia la
 * actualizacion algunas veces: tres de cada diez corridas en la medicion, que como guarda no sirve. La
 * escritura va al adaptador real: lo unico que se agrega es la espera de que el otro registro haya
 * insertado su hecho tambien. El punto es el `insert` y no la lectura a proposito, o el caso se
 * quedaria esperando a un registro que todavia tiene que esperar su turno.
 */
function synchronizeInserts(writers) {
  let arrived = 0;
  let release;
  const together = new Promise((resolve) => {
    release = resolve;
  });

  return writers.map((writer) => ({
    insert: async (movement) => {
      let insertion;

      try {
        insertion = await writer.insert(movement);
      } catch (error) {
        // Un fallo de un registro no puede dejar al otro esperando una cita que ya no va a llegar:
        // el caso tiene que fallar rapido, no colgar la suite.
        release();
        throw error;
      }

      arrived += 1;
      if (arrived === writers.length) {
        release();
      }

      await together;
      return insertion;
    },
  }));
}

function purchase(id, quantity) {
  return {
    id,
    articleId: 'ART-1',
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: 'WH-1',
    destinationLotId: 'LOT-1',
    destinationLocationId: 'LOC-1',
    quantity,
    occurredAt,
  };
}

test('two concurrent registrations on the same stock identity leave the sum of both', async () => {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  await seedLocation(pool, COMPANY, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['A', '1'],
    code: 'LOC-1',
  });

  // Dos sesiones y no una: los dos registros tienen que abrir su propia conexion, o el segundo trabajo
  // se uniria a la transaccion del primero y no habria carrera que probar.
  const one = dependencies(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE));
  const other = dependencies(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE));
  const [insertedFirst, insertedSecond] = synchronizeInserts([
    one.deps.movements,
    other.deps.movements,
  ]);

  const results = await Promise.all([
    MovementCommands.register({ ...one.deps, movements: insertedFirst }, purchase('MOV-1', 5)),
    MovementCommands.register({ ...other.deps, movements: insertedSecond }, purchase('MOV-2', 3)),
  ]);

  assert.deepEqual(
    results.map((result) => result.status),
    ['recorded', 'recorded'],
  );

  // Las dos cantidades entraron: 5 + 3. Un `saveMany` absoluto sobre una base leida sin bloqueo deja
  // 5 o deja 3, y el segundo registro pisa el efecto del primero sin decirlo.
  const stored = await one.stocks.findByPairs([pair]);

  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.quantity.value, 8);

  // El historial y la existencia tienen que decir lo mismo: el hecho perdido quedaria solo en uno.
  const history = await new PgMovementReader(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE)).list({
    limit: 10,
    offset: 0,
  });

  assert.deepEqual(
    history.map((movement) => movement.id.value).sort(),
    ['MOV-1', 'MOV-2'],
  );
});
