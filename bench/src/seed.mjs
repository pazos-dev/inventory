import { applySchema } from './database.mjs';

// La identidad de una existencia es (articulo, almacen, lote, ubicacion) con el indice unico
// `nulls not distinct` de `stock`: el lote y la ubicacion nulos son valores, no ausencias. Para que
// las filas sembradas sean todas identidades distintas se recorre la combinacion de ranuras segun el
// numero de fila: el lote sale de `slot % LOT_SLOTS` y la ubicacion de `slot / LOT_SLOTS`, con la
// ranura 0 de cada eje como "sin lote" y "sin ubicar". Cada par (articulo, almacen) avanza su propio
// `slot`, asi que ninguna fila repite la identidad de otra. Pasadas las 16 combinaciones por par, el
// lote lleva el numero de vuelta adelante (`LOT-2-1`) y la identidad vuelve a ser unica.
const LOT_SLOTS = 4;
const LOCATION_SLOTS = 4;
const LOCATIONS_PER_WAREHOUSE = LOCATION_SLOTS - 1;

/** Filas por sentencia: con `unnest` la siembra de 200 000 filas son decenas de viajes, no 200 000. */
const CHUNK = 5000;

export function seedPlan({ rows, articles, warehouses }) {
  if (rows < 1) {
    throw new Error('--rows tiene que ser 1 o mas');
  }

  if (articles < 1 || warehouses < 1) {
    throw new Error('--articles y --warehouses tienen que ser 1 o mas');
  }

  return { rows, articles, warehouses };
}

/**
 * Una fila de `stock` con el reparto pedido: articulos y almacenes rotando, y un cuarto de las filas
 * sin lote y otro cuarto sin ubicacion (una de cada dieciseis sin ninguno de los dos).
 */
export function seedRow(plan, index) {
  const warehouseNumber = Math.floor(index / plan.articles) % plan.warehouses;
  const slot = Math.floor(index / (plan.articles * plan.warehouses));
  const lotSlot = slot % LOT_SLOTS;
  const locationSlot = Math.floor(slot / LOT_SLOTS) % LOCATION_SLOTS;
  const round = Math.floor(slot / (LOT_SLOTS * LOCATION_SLOTS));

  return {
    articleId: `ART-${(index % plan.articles) + 1}`,
    warehouseId: `WH-${warehouseNumber + 1}`,
    lotId: lot(lotSlot, round),
    locationId: locationSlot === 0 ? null : `LOC-${warehouseNumber + 1}-${locationSlot}`,
    quantity: 1 + ((index * 37) % 500),
  };
}

function lot(lotSlot, round) {
  if (lotSlot === 0 && round === 0) {
    return null;
  }

  return round === 0 ? `LOT-${lotSlot}` : `LOT-${round}-${lotSlot}`;
}

/** Nulo si la tabla no existe todavia: es la diferencia entre una base vacia y cero filas. */
export async function stockRowCount(pool) {
  const { rows } = await pool.query("select to_regclass('public.stock') as table");

  if (rows[0].table === null) {
    return null;
  }

  const counted = await pool.query('select count(*) as rows from stock');

  return Number(counted.rows[0].rows);
}

/**
 * Deja la base del bench con exactamente `rows` existencias.
 *
 * Se saltea cuando el conteo ya coincide —sembrar 200 000 filas por corrida haria que nadie corriera
 * el bench dos veces— y `--reseed` la fuerza. Cuando siembra aplica el esquema entero: la base del
 * bench no guarda nada que no se pueda reconstruir, igual que la de los contratos.
 */
export async function seed(pool, plan, { reseed = false } = {}) {
  const existing = await stockRowCount(pool);

  if (!reseed && existing === plan.rows) {
    return { seeded: false, rows: existing, elapsedMs: 0 };
  }

  const started = Date.now();

  await applySchema(pool);
  await seedWarehouses(pool, plan.warehouses);
  await seedStock(pool, plan);

  return { seeded: true, rows: plan.rows, elapsedMs: Date.now() - started };
}

async function seedWarehouses(pool, warehouses) {
  const ids = [];
  const names = [];

  for (let warehouse = 1; warehouse <= warehouses; warehouse += 1) {
    ids.push(`WH-${warehouse}`);
    names.push(`Almacen ${warehouse}`);
  }

  await pool.query(
    'insert into warehouse (id, name) select * from unnest($1::text[], $2::text[])',
    [ids, names],
  );

  // Las ubicaciones son tres por almacen: una fila por ubicacion alcanza y se lee mejor que un
  // `unnest` de un arreglo de arreglos, que Postgres aplana.
  for (let warehouse = 1; warehouse <= warehouses; warehouse += 1) {
    for (let location = 1; location <= LOCATIONS_PER_WAREHOUSE; location += 1) {
      const id = `LOC-${warehouse}-${location}`;

      await pool.query(
        'insert into location (id, warehouse_id, segments, code) values ($1, $2, $3, $4)',
        [id, `WH-${warehouse}`, ['BENCH', String(location)], id],
      );
    }
  }
}

async function seedStock(pool, plan) {
  for (let start = 0; start < plan.rows; start += CHUNK) {
    const end = Math.min(start + CHUNK, plan.rows);
    const articles = [];
    const warehouses = [];
    const lots = [];
    const locations = [];
    const quantities = [];

    for (let index = start; index < end; index += 1) {
      const row = seedRow(plan, index);
      articles.push(row.articleId);
      warehouses.push(row.warehouseId);
      lots.push(row.lotId);
      locations.push(row.locationId);
      quantities.push(row.quantity);
    }

    await pool.query(
      `insert into stock (article_id, warehouse_id, lot_id, location_id, quantity)
       select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[])`,
      [articles, warehouses, lots, locations, quantities],
    );
  }
}
