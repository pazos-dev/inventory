import { deepEqual, equal, ok, rejects } from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, ApplicationError, CompanyId, Movement, MovementId } from '@pazos-dev/inventory-core';
import {
  movementReaderContract,
  movementWriterContract,
} from '@pazos-dev/inventory-core/contracts';

import { PgSession } from '../../dist/index.js';
import {
  ExclusiveWindowUnavailableError,
  MovementReadBackError,
  PgMovementReader,
  PgMovementWriter,
  SnapshotUnavailableError,
} from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedLocation, seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('movement-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);

after(async () => {
  await pool.end();
});

const JANUARY = new Date('2026-01-15T10:00:00.000Z');

function inbound(id, occurredAt = JANUARY) {
  return new Movement({
    id,
    articleId: 'ART-1',
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: 'WH-1',
    destinationLocationId: 'LOC-1',
    quantity: 1,
    occurredAt,
  });
}

const seed = [inbound('MOV-1'), inbound('MOV-2'), inbound('MOV-3')];

/**
 * Las claves foraneas de `movement` apuntan a almacenes y ubicaciones, y la suite de contratos solo
 * habla de movimientos: el fixture siembra los padres de los efectos que va a guardar.
 */
async function seedParents(movements) {
  for (const movement of movements) {
    for (const effect of movement.effects) {
      await seedWarehouse(pool, COMPANY, effect.warehouseId.value);

      if (effect.locationId !== null) {
        await seedLocation(pool, COMPANY, {
          id: effect.locationId.value,
          warehouseId: effect.warehouseId.value,
          segments: [],
          code: effect.locationId.value,
        });
      }
    }
  }
}

/** Guarda en el orden de la lista: `recorded_seq` sigue el orden de insercion, que es la historia. */
async function store(movements) {
  const writer = new PgMovementWriter(session);

  for (const movement of movements) {
    const insertion = await writer.insert(movement);
    equal(insertion.status, 'inserted', `the fixture could not store ${movement.id.value}`);
  }
}

async function emptyDatabaseWith(movements) {
  await resetDatabase(pool);
  await seedParents(movements);
  await store(movements);
}

async function createReader(movements = seed) {
  await emptyDatabaseWith(movements);
  return new PgMovementReader(session);
}

movementReaderContract({ createReader, seed });

movementWriterContract({
  createWriter: async () => {
    await resetDatabase(pool);
    await seedWarehouse(pool, COMPANY, 'WH-1');
    await seedLocation(pool, COMPANY, {
      id: 'LOC-1',
      warehouseId: 'WH-1',
      segments: [],
      code: 'LOC-1',
    });
    return new PgMovementWriter(session);
  },
});

test('movement reader refuses a cursor that does not exist instead of ending the history', async () => {
  const reader = await createReader();

  // Una pagina vacia se lee como el final: con un cursor que no existe, el que recorre la historia se
  // quedaria con media historia y sin senal de que le falta el resto.
  await rejects(
    () => reader.listAfter(new MovementId('MOV-UNKNOWN'), 10),
    (error) =>
      error.name === 'UnknownMovementCursorError' &&
      error.cursor === 'MOV-UNKNOWN' &&
      error.message ===
        'there is no movement with id MOV-UNKNOWN: the history cannot continue from it',
  );
});

test('movement reader returns the occurrence instant exactly as it was recorded', async () => {
  // La fecha del negocio se liga como instante: el offset del proceso que escribe no puede moverla.
  const occurredAt = new Date('2026-02-03T04:05:06.789-05:00');
  const movement = new Movement({
    id: 'MOV-INSTANT',
    articleId: 'ART-1',
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLocationId: 'LOC-1',
    destinationWarehouseId: 'WH-2',
    destinationLocationId: 'LOC-2',
    quantity: 3,
    occurredAt,
  });
  await emptyDatabaseWith([movement]);

  const found = await new PgMovementReader(session).findById(movement.id);

  ok(found !== null);
  ok(found.occurredAt instanceof Date);
  equal(found.occurredAt.getTime(), occurredAt.getTime());
  equal(found.occurredAt.toISOString(), '2026-02-03T09:05:06.789Z');
});

test('movement reader returns the lot of each effect of a stored movement', async () => {
  const movement = new Movement({
    id: 'MOV-LOTS',
    articleId: 'ART-1',
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    originLocationId: 'LOC-1',
    destinationWarehouseId: 'WH-2',
    destinationLotId: 'LOT-2',
    destinationLocationId: 'LOC-2',
    quantity: 2,
    occurredAt: JANUARY,
  });
  await emptyDatabaseWith([movement]);

  const listed = await new PgMovementReader(session).findByArticle(new ArticleId('ART-1'), {
    limit: 10,
    offset: 0,
  });

  deepEqual(
    listed.map((stored) => stored.effects.map((effect) => effect.lotId?.value ?? null)),
    [['LOT-1', 'LOT-2']],
  );
  deepEqual(
    listed.map((stored) => stored.effects.map((effect) => effect.locationId?.value ?? null)),
    [['LOC-1', 'LOC-2']],
  );
});

test('movement writer never overwrites a recorded movement with the same id', async () => {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, 'WH-1');
  await seedLocation(pool, COMPANY, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: [],
    code: 'LOC-1',
  });
  const writer = new PgMovementWriter(session);
  const recorded = inbound('MOV-KEPT');
  await writer.insert(recorded);

  // La repeticion la resuelve el indice unico: el segundo hecho no reemplaza al guardado.
  const insertion = await writer.insert(
    new Movement({
      id: 'MOV-KEPT',
      articleId: 'ART-1',
      reason: 'purchase',
      destinationWarehouseId: 'WH-1',
      destinationLocationId: 'LOC-1',
      quantity: 99,
      occurredAt: new Date('2026-05-05T00:00:00.000Z'),
    }),
  );

  ok(insertion.status === 'alreadyRecorded');
  equal(insertion.movement.quantity.value, recorded.quantity.value);
  equal(insertion.movement.occurredAt.getTime(), recorded.occurredAt.getTime());
});

/**
 * Sesion que responde el caso de la fila invisible: el insert choca con el id y la lectura siguiente
 * no ve nada, como la de una transaccion que todavia no commiteo o que se deshizo.
 */
function invisibleRowSession() {
  const calls = { insert: 0, read: 0 };

  return {
    calls,
    // La escritura sin empresa no existe: la sesion falsa responde una para no probar dos cosas a la vez.
    requireCompany: () => COMPANY,
    // La transaccion y la ventana compartida son del canal: este caso examina el ciclo de reintentos, y
    // la sesion falsa las responde sin abrir nada ni bloquear a nadie.
    transaction: async (_isolation, work) => work(),
    lockCompanyWindow: async () => undefined,
    query: async (sql) => {
      if (sql.includes('insert into movement')) {
        calls.insert += 1;
        return { rows: [], rowCount: 0 };
      }

      calls.read += 1;
      return { rows: [], rowCount: 0 };
    },
  };
}

test('movement writer gives up when the conflicting row stays invisible', async () => {
  const session = invisibleRowSession();
  const writer = new PgMovementWriter(session);

  // Reintentar solo sirve para el conflicto de una transaccion deshecha: una fila que nunca aparece
  // no se resuelve reintentando, asi que el tope corta el ciclo con un error con nombre.
  await rejects(
    () => writer.insert(inbound('MOV-GHOST')),
    (error) =>
      error instanceof MovementReadBackError &&
      error instanceof ApplicationError &&
      error.name === 'MovementReadBackError' &&
      error.movementId === 'MOV-GHOST' &&
      error.message ===
        'the movement MOV-GHOST could not be read back after the insert reported a conflict',
  );
  equal(session.calls.insert, 3);
  equal(session.calls.read, 3);
});

test('the adapter errors belong to the application error catalog', () => {
  // Quien atrapa `ApplicationError` clasifica el fallo sin conocer la clase, y el nombre y el mensaje
  // siguen siendo los mismos que ya leia quien los reconocia por texto.
  const snapshot = new SnapshotUnavailableError();
  const exclusive = new ExclusiveWindowUnavailableError();

  ok(snapshot instanceof ApplicationError);
  equal(snapshot.name, 'SnapshotUnavailableError');
  equal(
    snapshot.message,
    'a snapshot unit of work cannot join a transaction that did not open as snapshot',
  );
  ok(exclusive instanceof ApplicationError);
  equal(exclusive.name, 'ExclusiveWindowUnavailableError');
  equal(
    exclusive.message,
    'an exclusive unit of work cannot join a transaction that did not open as exclusive',
  );
});
