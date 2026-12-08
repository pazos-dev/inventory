import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { unitOfWorkContract } from '@pazos-dev/inventory-core/contracts';

import { PgSession, PgUnitOfWork, SnapshotUnavailableError } from '../../dist/index.js';
import { createPool, resetDatabase } from '../support/database.mjs';

const pool = createPool();
const session = new PgSession(pool);
const unitOfWork = new PgUnitOfWork(session);
const received = [];

after(async () => {
  await pool.end();
});

// El contrato observa las peticiones que recibe `run`, y el adaptador no lleva un registro de
// pruebas adentro: se anota en el borde y se delega.
function createUnitOfWork() {
  return {
    run: async (work, request) => {
      if (request !== undefined) received.push(request);
      return unitOfWork.run(work, request);
    },
  };
}

unitOfWorkContract({ createUnitOfWork, requests: () => received });

test('a snapshot unit of work runs in repeatable read', async () => {
  await resetDatabase(pool);

  const isolation = await unitOfWork.run(
    async () => {
      const { rows } = await session.query('show transaction_isolation');
      return rows[0].transaction_isolation;
    },
    { isolation: 'snapshot' },
  );

  assert.equal(isolation, 'repeatable read');
});

test('a unit of work that fails leaves nothing written', async () => {
  await resetDatabase(pool);

  await assert.rejects(
    unitOfWork.run(async () => {
      await session.query("insert into warehouse (id, name) values ('w1', 'Central')");
      throw new Error('the work failed');
    }),
    /the work failed/,
  );

  const { rows } = await pool.query('select id from warehouse');
  assert.deepEqual(rows, []);
});

test('a nested unit of work joins the outer transaction', async () => {
  await resetDatabase(pool);

  await assert.rejects(
    unitOfWork.run(async () => {
      await session.query("insert into warehouse (id, name) values ('w1', 'Central')");

      await unitOfWork.run(async () => {
        await session.query("insert into warehouse (id, name) values ('w2', 'Norte')");
      });

      throw new Error('the outer work failed');
    }),
    /the outer work failed/,
  );

  const { rows } = await pool.query('select id from warehouse order by id');
  assert.deepEqual(
    rows.map((row) => row.id),
    [],
  );
});

test('two concurrent unit of works run one after the other', async () => {
  await resetDatabase(pool);

  let secondStarted = false;
  const [first, second] = await Promise.all([
    unitOfWork.run(async () => {
      await session.query("insert into warehouse (id, name) values ('a', 'Alfa')");
      // Si las dos corrieran a la vez, la segunda ya habria leido antes de este commit.
      await new Promise((resolve) => setTimeout(resolve, 50));
      return 'slept';
    }),
    unitOfWork.run(async () => {
      secondStarted = true;
      const { rows } = await session.query('select id from warehouse order by id');
      return rows.map((row) => row.id);
    }),
  ]);

  // La segunda transaccion no empezo hasta que la primera commiteo: ve su fila y no hay solapamiento.
  assert.equal(first, 'slept');
  assert.equal(secondStarted, true);
  assert.deepEqual(second, ['a']);
});

test('a nested snapshot unit of work refuses a transaction that is not a snapshot', async () => {
  await resetDatabase(pool);

  // El nivel de aislamiento de una transaccion abierta no se puede subir: pedir la foto adentro de
  // una transaccion que no la tiene que fallar, no resolverse en silencio.
  await assert.rejects(
    unitOfWork.run(async () => {
      await unitOfWork.run(async () => undefined, { isolation: 'snapshot' });
    }),
    SnapshotUnavailableError,
  );
});

test('a nested snapshot unit of work inherits the snapshot of the outer one', async () => {
  await resetDatabase(pool);

  const isolation = await unitOfWork.run(
    async () =>
      unitOfWork.run(
        async () => {
          const { rows } = await session.query('show transaction_isolation');
          return rows[0].transaction_isolation;
        },
        { isolation: 'snapshot' },
      ),
    { isolation: 'snapshot' },
  );

  assert.equal(isolation, 'repeatable read');
});
