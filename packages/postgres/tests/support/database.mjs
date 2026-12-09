import { Pool } from 'pg';

import { ensureDatabase } from '../../scripts/ensure-database.mjs';
import { readSchemaSql } from '../../scripts/schema-sql.mjs';

// La base de los contratos es descartable: `schema.sql` la reconstruye entera y cada caso arranca
// vacio. No hay datos que conservar y por eso no hay migraciones. El cliente no entiende `\ir`, asi
// que el texto lo arma el lector de `schema/` en el mismo orden que `psql -f`.

export const databaseUrl = ensureDatabase();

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
    await pool.query(readSchemaSql());
  } catch (error) {
    throw new Error(
      `no se pudo aplicar schema.sql en ${databaseUrl}: ${error.message}\n` +
        'Define DATABASE_URL apuntando a una base descartable, o deja que el paquete levante la suya: ' +
        'con el Postgres del sistema instalado, la primera corrida crea un cluster en /tmp/inventory-pg.',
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
