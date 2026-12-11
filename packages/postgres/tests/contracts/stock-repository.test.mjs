import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, CompanyId, Movement, Stock } from '@pazos-dev/inventory-core';
import { stockRepositoryContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession, PgUnitOfWork } from '../../dist/index.js';
import { PgMovementWriter } from '../../dist/index.js';
import { PgStockRepository } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';
import { seedLocation, seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const COMPANY = new CompanyId('stock-repository-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const unitOfWork = new PgUnitOfWork(session);

after(async () => {
  await pool.end();
});

// Almacenes y ubicaciones que las claves foraneas exigen. La suite escribe existencias; las filas
// padre que no le tocan a ella las crea el fixture.
async function seedParents() {
  await seedWarehouse(pool, COMPANY, 'WH-1', 'Central');
  await seedWarehouse(pool, COMPANY, 'WH-2', 'Norte');
  await seedLocation(pool, COMPANY, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['A', '1'],
    code: 'LOC-1',
  });
  await seedLocation(pool, COMPANY, {
    id: 'LOC-2',
    warehouseId: 'WH-1',
    segments: ['A', '2'],
    code: 'LOC-2',
  });
}

// El contrato crea su repositorio al empezar cada caso: ahi se trunca la base y se siembran los
// padres, asi que ningun caso ve lo que dejo el anterior.
async function createRepository() {
  await resetDatabase(pool);
  await seedParents();
  return new PgStockRepository(session);
}

stockRepositoryContract({ createRepository });

const article = new ArticleId('ART-1');

// La primera escritura de una identidad lleva la version uno: la ausencia de fila cuenta como cero.
function stock(lotId, quantity, version = 1) {
  return new Stock({
    articleId: article.value,
    warehouseId: 'WH-1',
    lotId,
    locationId: null,
    quantity,
    version,
  });
}

test('the stock upsert keeps one row for an identity whose lot is null', async () => {
  await resetDatabase(pool);
  await seedParents();
  const repository = new PgStockRepository(session);

  await repository.saveMany([stock(null, 5)]);
  // La segunda escritura continua la version que la primera dejo guardada.
  await repository.saveMany([stock(null, 9, 2)]);

  // El upsert nombro el indice `nulls not distinct`: dos filas con lote nulo colisionan, asi que la
  // identidad sigue siendo una y el lote guardado sigue siendo nulo.
  const found = await repository.findByArticle(article, { limit: 10, offset: 0 });

  assert.equal(found.length, 1);
  assert.equal(found[0]?.lotId, null);
  assert.equal(found[0]?.quantity.value, 9);
  assert.equal(found[0]?.version, 2);
});

test('replaceAll runs inside the transaction the caller opened', async () => {
  await resetDatabase(pool);
  await seedParents();
  const repository = new PgStockRepository(session);
  await repository.saveMany([stock('LOT-1', 5)]);

  await assert.rejects(
    unitOfWork.run(async () => {
      await repository.replaceAll([stock('LOT-2', 13)]);
      throw new Error('la reconstruccion fallo');
    }),
    /la reconstruccion fallo/,
  );

  // El borrado de `replaceAll` no commiteo solo: la existencia que estaba sigue ahi y la nueva no entro.
  const found = await repository.findByArticle(article, { limit: 10, offset: 0 });

  assert.equal(found.length, 1);
  assert.equal(found[0]?.lotId?.value, 'LOT-1');
  assert.equal(found[0]?.quantity.value, 5);
});

test('saveMany writes one row when the batch repeats an identity', async () => {
  await resetDatabase(pool);
  await seedParents();
  const repository = new PgStockRepository(session);

  // Un solo `insert ... on conflict` no puede tocar la misma fila dos veces, asi que el lote se
  // escribe por rondas: la ausencia cuenta como cero, la primera aparicion lleva uno, la segunda dos
  // y la fila queda una sola con la ultima cantidad y la ultima version.
  await repository.saveMany([stock(null, 5), stock('LOT-1', 7), stock(null, 9, 2)]);

  const found = await repository.findByArticle(article, { limit: 10, offset: 0 });
  const byLot = found.map((each) => [each.lotId?.value ?? null, each.quantity.value, each.version]);

  assert.deepEqual(byLot.sort(), [
    [null, 9, 2],
    ['LOT-1', 7, 1],
  ]);
});

function inbound(id, quantity, destinationLocationId = 'LOC-1') {
  return new Movement({
    id,
    articleId: 'ART-1',
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: 'WH-1',
    destinationLocationId,
    quantity,
    occurredAt: new Date('2026-01-15T10:00:00.000Z'),
  });
}

// La identidad de la existencia incluye la ubicacion: el efecto del movimiento y la fila que la prueba
// escribe tienen que coincidir, o el total que se compara son dos existencias distintas.
function storedAt(locationId, quantity, version = 1) {
  return new Stock({
    articleId: article.value,
    warehouseId: 'WH-1',
    lotId: null,
    locationId,
    quantity,
    version,
  });
}

// Cuenta las conexiones ajenas detenidas esperando un bloqueo. Es la unica forma observable de saber
// que el registro quedo detras de la ventana y no que simplemente tardo.
async function waitsBehindTheWindow(timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const { rows } = await pool.query(
      "select count(*)::int as count from pg_stat_activity where wait_event_type = 'Lock'" +
        ' and datname = current_database() and pid <> pg_backend_pid()',
    );

    if (rows[0].count > 0) return true;
    if (Date.now() > deadline) return false;

    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('a rebuild window cannot lose a movement its snapshot never saw', async () => {
  await resetDatabase(pool);
  await seedParents();

  const stocks = new PgStockRepository(session);
  const movements = new PgMovementWriter(session);
  await movements.insert(inbound('MOV-1', 1));
  await stocks.saveMany([storedAt('LOC-1', 1)]);

  // El registro va por otra sesion: con la del rebuild, su trabajo se uniria a la misma transaccion
  // y no habria nada que probar.
  const otherSession = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const otherUnitOfWork = new PgUnitOfWork(otherSession);
  const otherStocks = new PgStockRepository(otherSession);
  const otherMovements = new PgMovementWriter(otherSession);

  let registered;
  await unitOfWork.run(
    async () => {
      // La reconstruccion lee el historial y de ahi escribe la proyeccion. Un movimiento que commitea
      // en el medio queda en el historial y no en la existencia: ambas dejan de decir lo mismo y no
      // hay forma de notarlo despues.
      await stocks.findByArticle(article, { limit: 10, offset: 0 });

      registered = otherUnitOfWork.run(async () => {
        const current = await otherStocks.findByArticle(article, { limit: 10, offset: 0 });
        const total = current.reduce((sum, each) => sum + each.quantity.value, 0);
        // El registro escribe la version siguiente a la que leyo, como cualquier escritura viva.
        const version = (current[0]?.version ?? 0) + 1;
        await otherMovements.insert(inbound('MOV-2', 5));
        await otherStocks.saveMany([storedAt('LOC-1', total + 5, version)]);
      });

      // El registro no puede avanzar mientras la ventana esta abierta: si avanzara, su movimiento
      // quedaria fuera de la foto que la reconstruccion esta por escribir.
      assert.equal(await waitsBehindTheWindow(), true);

      await stocks.replaceAll([storedAt('LOC-1', 1)]);
    },
    { isolation: 'snapshot', exclusive: true },
  );

  await registered;

  const found = await stocks.findByArticle(article, { limit: 10, offset: 0 });
  const total = found.reduce((sum, each) => sum + each.quantity.value, 0);

  // El historial tiene una entrada de uno y otra de cinco: la existencia no puede decir otra cosa.
  assert.equal(total, 6);
});

test('a movement the rebuild never read survives when it lands on another identity', async () => {
  await resetDatabase(pool);
  await seedParents();

  const stocks = new PgStockRepository(session);
  const movements = new PgMovementWriter(session);
  await movements.insert(inbound('MOV-1', 1));
  await stocks.saveMany([storedAt('LOC-1', 1)]);

  const otherSession = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const otherUnitOfWork = new PgUnitOfWork(otherSession);
  const otherStocks = new PgStockRepository(otherSession);
  const otherMovements = new PgMovementWriter(otherSession);

  let registered;
  await unitOfWork.run(
    async () => {
      await stocks.findByArticle(article, { limit: 10, offset: 0 });

      // Este movimiento cae en una identidad que ni siquiera existia en la foto: el borrado del
      // rebuild no la ve y el `insert` no choca con ella.
      registered = otherUnitOfWork.run(async () => {
        await otherMovements.insert(inbound('MOV-2', 5, 'LOC-2'));
        await otherStocks.saveMany([storedAt('LOC-2', 5)]);
      });

      // Este registro cae en una identidad que la foto no tenia, asi que su fila sobrevive al borrado
      // igual: lo que el caso fija es que la ventana lo frena, no que lo rescate.
      assert.equal(await waitsBehindTheWindow(), true);

      await stocks.replaceAll([storedAt('LOC-1', 1)]);
    },
    { isolation: 'snapshot', exclusive: true },
  );

  await registered;

  const found = await stocks.findByArticle(article, { limit: 10, offset: 0 });
  const total = found.reduce((sum, each) => sum + each.quantity.value, 0);

  assert.equal(total, 6);
});

test('saveMany writes a batch larger than one statement can bind', async () => {
  await resetDatabase(pool);
  await seedParents();
  const repository = new PgStockRepository(session);

  // Cinco parametros por fila contra el tope de 65535 de Postgres: catorce mil identidades no entran
  // en un solo `insert`, asi que el lote se escribe por tandas y no se queda a mitad de camino.
  const batch = Array.from({ length: 14000 }, (_, index) => stock(`LOT-${index}`, index + 1));

  await repository.saveMany(batch);

  assert.equal((await repository.findByArticle(article, { limit: batch.length, offset: 0 })).length, batch.length);
});

test('an exclusive window waits for the write in flight and then reads it', async () => {
  await resetDatabase(pool);
  await seedParents();

  const writerSession = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const writerUnitOfWork = new PgUnitOfWork(writerSession);
  const writerMovements = new PgMovementWriter(writerSession);

  let inserted;
  const written = new Promise((resolve) => {
    inserted = resolve;
  });
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });

  // La transaccion que ya escribio el hecho y todavia no commiteo: es a la que la ventana tiene que
  // esperar antes de fijar su foto. El `commit` es el que la resuelve.
  const writing = writerUnitOfWork.run(async () => {
    await writerMovements.insert(inbound('MOV-inflight', 3));
    inserted();
    await held;
  });

  await written;

  const window = unitOfWork.run(
    async () => {
      const { rows } = await session.query('select id from movement order by id');
      return rows.map((row) => row.id);
    },
    { isolation: 'snapshot', exclusive: true },
  );

  // El bloqueo se toma antes de la primera lectura, asi que espera al que esta en vuelo; el snapshot
  // se fija despues y el hecho entra en la foto. Con el bloqueo tomado despues de leer, la foto
  // quedaria sin el y el caso devolveria una lista vacia.
  assert.equal(await waitsBehindTheWindow(), true);

  release();
  await writing;

  assert.deepEqual(await window, ['MOV-inflight']);
});
