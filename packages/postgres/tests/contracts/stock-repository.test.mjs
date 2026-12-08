import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, Stock } from '@pazos-dev/inventory-core';
import { stockRepositoryContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession, PgUnitOfWork } from '../../dist/index.js';
import { PgStockRepository } from '../../dist/index.js';
import { createPool, resetDatabase } from '../support/database.mjs';
import { seedLocation, seedWarehouse } from '../support/seed.mjs';

const pool = createPool();
const session = new PgSession(pool);
const unitOfWork = new PgUnitOfWork(session);

after(async () => {
  await pool.end();
});

// Almacenes y ubicaciones que las claves foraneas exigen. La suite escribe existencias; las filas
// padre que no le tocan a ella las crea el fixture.
async function seedParents() {
  await seedWarehouse(pool, 'WH-1', 'Central');
  await seedWarehouse(pool, 'WH-2', 'Norte');
  await seedLocation(pool, {
    id: 'LOC-1',
    warehouseId: 'WH-1',
    segments: ['A', '1'],
    code: 'LOC-1',
  });
  await seedLocation(pool, {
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

function stock(lotId, quantity) {
  return new Stock({
    articleId: article.value,
    warehouseId: 'WH-1',
    lotId,
    locationId: null,
    quantity,
  });
}

test('the stock upsert keeps one row for an identity whose lot is null', async () => {
  await resetDatabase(pool);
  await seedParents();
  const repository = new PgStockRepository(session);

  await repository.saveMany([stock(null, 5)]);
  await repository.saveMany([stock(null, 9)]);

  // El upsert nombro el indice `nulls not distinct`: dos filas con lote nulo colisionan, asi que la
  // identidad sigue siendo una y el lote guardado sigue siendo nulo.
  const found = await repository.findByArticle(article);

  assert.equal(found.length, 1);
  assert.equal(found[0]?.lotId, null);
  assert.equal(found[0]?.quantity.value, 9);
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
  const found = await repository.findByArticle(article);

  assert.equal(found.length, 1);
  assert.equal(found[0]?.lotId?.value, 'LOT-1');
  assert.equal(found[0]?.quantity.value, 5);
});

test('saveMany writes one row when the batch repeats an identity', async () => {
  await resetDatabase(pool);
  await seedParents();
  const repository = new PgStockRepository(session);

  // Un solo `insert ... on conflict` no puede tocar la misma fila dos veces: el lote se escribe una
  // vez y la cantidad que queda es la ultima, que es lo mismo que dejaria escribirlas en orden.
  await repository.saveMany([stock(null, 5), stock('LOT-1', 7), stock(null, 9)]);

  const found = await repository.findByArticle(article);
  const byLot = found.map((each) => [each.lotId?.value ?? null, each.quantity.value]);

  assert.deepEqual(byLot.sort(), [
    [null, 9],
    ['LOT-1', 7],
  ]);
});

test('saveMany writes a batch larger than one statement can bind', async () => {
  await resetDatabase(pool);
  await seedParents();
  const repository = new PgStockRepository(session);

  // Cinco parametros por fila contra el tope de 65535 de Postgres: catorce mil identidades no entran
  // en un solo `insert`, asi que el lote se escribe por tandas y no se queda a mitad de camino.
  const batch = Array.from({ length: 14000 }, (_, index) => stock(`LOT-${index}`, index + 1));

  await repository.saveMany(batch);

  assert.equal((await repository.findByArticle(article)).length, batch.length);
});
