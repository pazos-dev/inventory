import { readFileSync } from 'node:fs';

import { Pool } from 'pg';

// La base de los contratos es descartable: `schema.sql` la reconstruye entera y cada caso arranca
// vacio. No hay datos que conservar y por eso no hay migraciones.
const schemaFile = new URL('../../schema.sql', import.meta.url);

export const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/inventory_test';

let schemaApplied = false;

export function createPool() {
  return new Pool({ connectionString: databaseUrl, max: 8 });
}

/**
 * Aplica `schema.sql` una vez por proceso. Si la base no responde, falla con lo que hay que hacer:
 * un adaptador sin sus contratos corriendo no esta verificado, y saltear las pruebas seria mentir.
 */
export async function ensureSchema(pool) {
  if (schemaApplied) return;

  try {
    await pool.query(readFileSync(schemaFile, 'utf8'));
  } catch (error) {
    throw new Error(
      `no se pudo aplicar schema.sql en ${databaseUrl}: ${error.message}\n` +
        'Levanta un Postgres descartable, por ejemplo:\n' +
        '  initdb -D /tmp/inventory-pg -U postgres --auth=trust\n' +
        '  pg_ctl -D /tmp/inventory-pg -o "-p 55432 -c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp/inventory-pg" start\n' +
        '  createdb -h 127.0.0.1 -p 55432 -U postgres inventory_test\n' +
        'y exporta DATABASE_URL=postgres://postgres@127.0.0.1:55432/inventory_test',
      { cause: error },
    );
  }

  schemaApplied = true;
}

export async function resetDatabase(pool) {
  await ensureSchema(pool);
  await pool.query(
    'truncate warehouse, location, movement, stock, stock_minimum, reservation restart identity cascade',
  );
}
