import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { CompanyId } from '@pazos-dev/inventory-core';
import { unitOfWorkContract } from '@pazos-dev/inventory-core/contracts';

import {
  ExclusiveWindowUnavailableError,
  PgSession,
  PgUnitOfWork,
  SnapshotUnavailableError,
} from '../../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from '../support/database.mjs';

const pool = createPool();
const COMPANY = new CompanyId('unit-of-work-contract');
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const unitOfWork = new PgUnitOfWork(session);
// La ventana que bloquea las tablas del historial y su proyeccion es la de sistema: la de una empresa
// coordina con un bloqueo de asesoramiento de esa empresa.
const systemSession = new PgSession(pool, null);
const systemUnitOfWork = new PgUnitOfWork(systemSession);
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
      await session.query(
        `insert into warehouse (company_id, id, name) values ('${COMPANY.value}', 'w1', 'Central')`,
      );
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
      await session.query(
        `insert into warehouse (company_id, id, name) values ('${COMPANY.value}', 'w1', 'Central')`,
      );

      await unitOfWork.run(async () => {
        await session.query(
          `insert into warehouse (company_id, id, name) values ('${COMPANY.value}', 'w2', 'Norte')`,
        );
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
        await session.query(
          `insert into warehouse (company_id, id, name) values ('${COMPANY.value}', 'a', 'Alfa')`,
        );
        await readBySecond;
        await secondDone;
        const { rows } = await session.query('select id from warehouse order by id');
        return rows.map((row) => row.id);
      },
      { isolation: 'snapshot' },
    ),
    unitOfWork.run(
      async () => {
        await session.query(
          `insert into warehouse (company_id, id, name) values ('${COMPANY.value}', 'b', 'Beta')`,
        );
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
async function heldExclusiveLocks(open = session) {
  const { rows } = await open.query(
    "select count(*)::int as count from pg_locks where mode = 'AccessExclusiveLock'" +
      " and relation in ('stock'::regclass, 'movement'::regclass) and pid = pg_backend_pid()",
  );

  return rows[0].count;
}

// El bloqueo de asesoramiento de la ventana de una empresa, en la conexion que lo tiene abierto.
async function heldAdvisoryWindows(open = session) {
  const { rows } = await open.query(
    "select count(*)::int as count from pg_locks where locktype = 'advisory'" +
      " and mode = 'ExclusiveLock' and pid = pg_backend_pid()",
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
  // de que terminaron las transacciones que estaban en vuelo. Es la ventana de sistema, la unica que
  // puede frenar a todas las empresas porque reescribe todas.
  const locks = await systemUnitOfWork.run(() => heldExclusiveLocks(systemSession), {
    isolation: 'snapshot',
    exclusive: true,
  });

  assert.equal(locks, 2);
});

test('an exclusive window of a company takes its own lock and leaves the tables alone', async () => {
  await resetDatabase(pool);

  // La ventana de una empresa es un bloqueo de asesoramiento: las tablas quedan libres para las demas
  // empresas, que no tienen nada que ver con esta reconstruccion.
  const [tables, advisory] = await unitOfWork.run(
    async () => [await heldExclusiveLocks(), await heldAdvisoryWindows()],
    { isolation: 'snapshot', exclusive: true },
  );

  assert.equal(tables, 0);
  assert.equal(advisory, 1);
});

// El bloqueo de sesion de la ventana no lo suelta el `commit`: si quedara tomado, la conexion volveria
// al pool con la ventana de esa empresa y su proxima reconstruccion se esperaria a si misma.
test('an exclusive window of a company releases its lock when it ends', async () => {
  await resetDatabase(pool);

  await unitOfWork.run(async () => undefined, { isolation: 'snapshot', exclusive: true });
  const advisory = await heldAdvisoryWindows();

  assert.equal(advisory, 0);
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

  const locks = await systemUnitOfWork.run(
    async () =>
      systemUnitOfWork.run(() => heldExclusiveLocks(systemSession), {
        isolation: 'snapshot',
        exclusive: true,
      }),
    { isolation: 'snapshot', exclusive: true },
  );

  assert.equal(locks, 2);
});
