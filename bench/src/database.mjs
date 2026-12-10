import { Client, Pool } from 'pg';

import { ensureDatabase } from '../../packages/postgres/scripts/ensure-database.mjs';
import { readSchemaSql } from '../../packages/postgres/scripts/schema-sql.mjs';

// La base del bench es propia y vive en el mismo cluster descartable que levantan los contratos:
// `inventory_bench` al lado de `inventory_test`. Asi el bench nunca borra ni carga filas que una
// suite de contrato este mirando, y tirar el cluster se lleva las dos.
const BENCH_DATABASE = process.env.INVENTORY_BENCH_DATABASE ?? 'inventory_bench';
const SAFE_NAME = /^[a-z_][a-z0-9_]*$/i;

/**
 * La empresa que simula el bench: una sola, y siempre la misma.
 *
 * El id es estable porque la siembra se saltea cuando el conteo de filas ya coincide: una empresa
 * nueva por corrida sembraria filas que nadie vuelve a leer y dejaria la base creciendo sin medir
 * nada. Todo lo que el bench escribe la lleva y el SQL del modo `direct` filtra por ella, igual que
 * el adaptador.
 */
export const BENCH_COMPANY = 'BENCH';

/**
 * La URL de la base del bench.
 *
 * Con `BENCH_DATABASE_URL` se usa tal cual —quien la define ya sabe cual es su base descartable—.
 * Sin ella se toma el cluster que resuelve `ensureDatabase()` (el mismo de los contratos) y se
 * cambia el nombre de la base por el del bench, creandola si no esta.
 */
export async function benchDatabaseUrl() {
  const explicit = process.env.BENCH_DATABASE_URL;

  if (explicit !== undefined && explicit !== '') {
    return explicit;
  }

  const maintenance = ensureDatabase();
  const url = new URL(maintenance);
  url.pathname = `/${BENCH_DATABASE}`;

  await createIfMissing(maintenance, BENCH_DATABASE);

  return url.toString();
}

async function createIfMissing(maintenanceUrl, database) {
  if (!SAFE_NAME.test(database)) {
    throw new Error(`INVENTORY_BENCH_DATABASE tiene que ser un identificador simple: ${database}`);
  }

  const client = new Client({ connectionString: maintenanceUrl });
  await client.connect();

  try {
    const { rows } = await client.query('select 1 from pg_database where datname = $1', [database]);

    if (rows.length === 0) {
      await client.query(`create database "${database}"`);
    }
  } finally {
    await client.end();
  }
}

/**
 * El esquema se aplica con el lector de `packages/postgres/scripts/schema-sql.mjs`, no con una copia
 * del DDL: es el mismo texto que ejecutaria `psql -f schema.sql`, e incluye el `drop` inicial.
 */
export async function applySchema(pool) {
  await pool.query(readSchemaSql());
}

export function openPool(url, max) {
  return new Pool({ connectionString: url, max, statement_timeout: 120_000 });
}

/**
 * Lo que la base ocupa en disco, en bytes. Es parte del costo de la siembra —un millon de movimientos
 * con sus indices no es gratis— y el numero que dice si el tamano siguiente entra.
 */
export async function databaseSize(pool) {
  const { rows } = await pool.query('select pg_database_size(current_database()) as bytes');

  return Number(rows[0].bytes);
}
