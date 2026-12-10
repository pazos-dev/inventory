import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { ArticleId, CompanyId, WarehouseId } from '@pazos-dev/inventory-core';

import { PgSession, PgStockRepository } from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool } from '../support/database.mjs';

const pool = createPool();
const other = createPool();
// Las dos sesiones son de la misma empresa: el par que se bloquea es el mismo, no dos ajenos.
const COMPANY = new CompanyId('stock-pair-lock-contract');

after(async () => {
  await pool.end();
  await other.end();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pair(article, warehouse) {
  return { articleId: new ArticleId(article), warehouseId: new WarehouseId(warehouse) };
}

/** Dos promesas: una avisa que el bloqueo se tomo, la otra lo suelta. */
function gate() {
  let open;
  let release;
  const reached = new Promise((resolve) => (open = resolve));
  const held = new Promise((resolve) => (release = resolve));

  return { reached, held, open: () => open(), release: () => release() };
}

test('the pair lock keeps a second transaction waiting until the first one ends', async () => {
  const one = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const otherSession = new PgSession(other, COMPANY, TEST_APPLICATION_ROLE);
  const locked = gate();
  const order = [];

  const first = one.transaction(undefined, async () => {
    await new PgStockRepository(one).lockByPairs([pair('ART-1', 'WH-1')]);
    locked.open();
    await locked.held;
  });

  await locked.reached;

  let secondFinished = false;
  const second = otherSession
    .transaction(undefined, () =>
      new PgStockRepository(otherSession).lockByPairs([pair('ART-1', 'WH-1')]),
    )
    .then(() => {
      secondFinished = true;
    });

  let waited = false;
  try {
    await sleep(300);
    waited = !secondFinished;
  } finally {
    // La pausa se suelta siempre: una guarda que falla no puede dejar la transaccion abierta.
    locked.release();
  }

  await first;
  order.push('first');
  await second;
  order.push('second');

  assert.equal(waited, true, 'the second transaction cannot take the pair the first one holds');
  assert.deepEqual(
    order,
    ['first', 'second'],
    'the lock lasts until the transaction that took it ends',
  );
});

// El orden se ordena adentro de una llamada, que es como la usa el registro: un movimiento lleva sus
// pares de una vez. Este caso no parte cada toma en dos llamadas a proposito: dos llamadas sueltas en
// orden inverso se cruzan aunque cada una ordene su propia lista, y eso no es lo que el puerto promete.
test('two transactions locking the same two pairs in opposite input order do not deadlock', async () => {
  const one = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const otherSession = new PgSession(other, COMPANY, TEST_APPLICATION_ROLE);
  const errors = [];

  const left = one
    .transaction(undefined, async () => {
      await new PgStockRepository(one).lockByPairs([pair('ART-9', 'WH-9'), pair('ART-8', 'WH-8')]);
      await sleep(300);
    })
    .catch((error) => errors.push(error.code ?? error.message));
  const right = otherSession
    .transaction(undefined, async () => {
      await new PgStockRepository(otherSession).lockByPairs([
        pair('ART-8', 'WH-8'),
        pair('ART-9', 'WH-9'),
      ]);
      await sleep(300);
    })
    .catch((error) => errors.push(error.code ?? error.message));

  await Promise.all([left, right]);

  assert.deepEqual(errors, [], 'sorted keys have to keep the two transactions from a circular wait');
});
