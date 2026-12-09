import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { unitOfWorkContract } from '@pazos-dev/inventory-core/contracts';

import {
  ExclusiveWindowUnavailableError,
  PgSession,
  PgUnitOfWork,
  SnapshotUnavailableError,
} from '../../dist/index.js';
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

test('concurrent snapshot unit of works run on their own snapshot', async () => {
  await resetDatabase(pool);

  let secondRead;
  const readBySecond = new Promise((resolve) => {
    secondRead = resolve;
  });
  let secondFinished;
  const secondDone = new Promise((resolve) => {
    secondFinished = resolve;
  });

  // Las dos piden `snapshot`, asi que la foto de cada una se fija en su primer statement y el orden
  // de los commits deja de importar: la primera nunca puede ver la fila de la segunda.
  const [first, second] = await Promise.all([
    unitOfWork.run(
      async () => {
        await session.query("insert into warehouse (id, name) values ('a', 'Alfa')");
        await readBySecond;
        await secondDone;
        const { rows } = await session.query('select id from warehouse order by id');
        return rows.map((row) => row.id);
      },
      { isolation: 'snapshot' },
    ),
    unitOfWork.run(
      async () => {
        await session.query("insert into warehouse (id, name) values ('b', 'Beta')");
        const { rows } = await session.query('select id from warehouse order by id');
        secondRead();
        secondFinished();
        return rows.map((row) => row.id);
      },
      { isolation: 'snapshot' },
    ),
  ]);

  assert.deepEqual(first, ['a']);
  assert.deepEqual(second, ['b']);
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

// Cuantos bloqueos exclusivos tiene abiertos esta conexion sobre las dos tablas de la reconstruccion.
async function heldExclusiveLocks() {
  const { rows } = await session.query(
    "select count(*)::int as count from pg_locks where mode = 'AccessExclusiveLock'" +
      " and relation in ('stock'::regclass, 'movement'::regclass) and pid = pg_backend_pid()",
  );

  return rows[0].count;
}

test('a snapshot unit of work does not lock anything', async () => {
  await resetDatabase(pool);

  // El snapshot fija el instante de la lectura y no impide que otro escriba: quien necesita las dos
  // cosas pide `exclusive`, y dos ventanas de lectura concurrentes siguen sin verse entre si.
  const locks = await unitOfWork.run(heldExclusiveLocks, { isolation: 'snapshot' });

  assert.equal(locks, 0);
});

test('an exclusive window locks the history and its projection before the work runs', async () => {
  await resetDatabase(pool);

  // El bloqueo se toma antes del trabajo y no al escribir: es lo que hace que la foto se fije despues
  // de que terminaron las transacciones que estaban en vuelo.
  const locks = await unitOfWork.run(heldExclusiveLocks, {
    isolation: 'snapshot',
    exclusive: true,
  });

  assert.equal(locks, 2);
});

test('a nested exclusive window refuses a transaction that did not open as one', async () => {
  await resetDatabase(pool);

  // Adentro de una transaccion que ya leyo, el bloqueo llega tarde y no cierra nada: el pedido falla
  // en vez de cumplirse a medias. La de afuera es snapshot —si no, el que falla es el aislamiento— y
  // no es exclusiva.
  await assert.rejects(
    unitOfWork.run(
      async () => {
        await unitOfWork.run(async () => undefined, { exclusive: true });
      },
      { isolation: 'snapshot' },
    ),
    ExclusiveWindowUnavailableError,
  );
});

test('a nested exclusive window joins the window of the outer one', async () => {
  await resetDatabase(pool);

  const locks = await unitOfWork.run(
    async () => unitOfWork.run(heldExclusiveLocks, { isolation: 'snapshot', exclusive: true }),
    { isolation: 'snapshot', exclusive: true },
  );

  assert.equal(locks, 2);
});
