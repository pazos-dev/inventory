import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// El paquete no trae Docker ni migraciones: si no hay `DATABASE_URL`, se levanta un cluster
// descartable con el Postgres del sistema. Vive en /tmp, no toca al cluster de la maquina y se puede
// tirar con `rm -rf`. Con `DATABASE_URL` definido, este archivo no hace nada.
const DATA = process.env.INVENTORY_PG_DATA ?? '/tmp/inventory-pg';
const PORT = process.env.INVENTORY_PG_PORT ?? '55432';
const DATABASE = process.env.INVENTORY_PG_DATABASE ?? 'inventory_test';
const HOST = '127.0.0.1';

export const databaseUrl = `postgres://postgres@${HOST}:${PORT}/${DATABASE}`;

export function ensureDatabase() {
  if (process.env.DATABASE_URL !== undefined && process.env.DATABASE_URL !== '') {
    return process.env.DATABASE_URL;
  }

  if (!ready()) {
    initialise();
    start();
    waitUntilReady();
  }

  createIfMissing();

  return databaseUrl;
}

function ready() {
  const result = spawnSync('pg_isready', ['-h', HOST, '-p', PORT], { stdio: 'ignore' });

  return result.status === 0;
}

function initialise() {
  if (existsSync(`${DATA}/PG_VERSION`)) {
    return;
  }

  run('initdb', ['-D', DATA, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C']);
}

function start() {
  // `fsync` apagado: es una base de pruebas que se reconstruye entera en cada corrida.
  run('pg_ctl', [
    '-D',
    DATA,
    '-o',
    `-p ${PORT} -c listen_addresses=${HOST} -c unix_socket_directories=${DATA} -c fsync=off -c full_page_writes=off -c synchronous_commit=off`,
    '-l',
    `${DATA}.log`,
    'start',
  ]);
}

function waitUntilReady() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (ready()) {
      return;
    }
    spawnSync('sleep', ['0.1']);
  }

  throw new Error(`Postgres no respondio en ${HOST}:${PORT}: ${DATA}.log tiene el motivo`);
}

function createIfMissing() {
  const exists = run('psql', [
    '-h',
    HOST,
    '-p',
    PORT,
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-tAc',
    `select 1 from pg_database where datname = '${DATABASE}'`,
  ]);

  if (exists.stdout.trim() !== '') {
    return;
  }

  run('createdb', ['-h', HOST, '-p', PORT, '-U', 'postgres', DATABASE]);
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });

  if (result.error !== undefined) {
    throw new Error(
      `${command} no esta disponible: define DATABASE_URL o instala el cliente y el servidor de Postgres`,
      { cause: result.error },
    );
  }

  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} fallo: ${result.stderr.trim()}`);
  }

  return result;
}
