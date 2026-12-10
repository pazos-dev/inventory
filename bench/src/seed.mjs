import { BENCH_COMPANY, applySchema } from './database.mjs';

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

/**
 * La referencia de las compras que siembra el bench.
 *
 * El historial no la interpreta —es un documento opaco, como un remito— y aca sirve para contar lo
 * sembrado sin confundirlo con los movimientos que dejan las corridas de registro: sin esto,
 * despues de una corrida el conteo de `movement` ya no dice si el historial del bench esta puesto.
 */
const SEEDED_REFERENCE = 'BENCH-SEED';

// El historial se reproduce por `recorded_seq`, no por fecha, pero una fecha que crece con el mismo
// orden es lo que hace que la secuencia signifique algo. Un minuto entre hechos alcanza para que el
// historial se lea como una linea de tiempo sin salirse del rango de `timestamptz`.
const FIRST_OCCURRED_AT = Date.UTC(2025, 0, 1);
const OCCURRED_AT_STEP_MS = 60_000;

export function seedPlan({ rows, articles, warehouses, movements, quantity = 0 }) {
  if (rows < 1) {
    throw new Error('--rows tiene que ser 1 o mas');
  }

  if (articles < 1 || warehouses < 1) {
    throw new Error('--articles y --warehouses tienen que ser 1 o mas');
  }

  if (movements < 0) {
    throw new Error('--movements no puede ser negativo');
  }

  // Cero no es una cantidad: es el reparto de 1 a 500 que el bench siembra desde siempre.
  if (quantity < 0) {
    throw new Error('--quantity no puede ser negativo');
  }

  // El tope se valida aca y no al sembrar: una siembra que se corta a la mitad deja la base con
  // existencias que ningun historial explica, que es exactamente el estado que el bench no quiere.
  const capacity = totalCapacity(rows, quantity);

  if (movements > capacity) {
    throw new Error(
      `--movements=${movements} no entra en --rows=${rows}: las cantidades sembradas suman ${capacity} ` +
        'y cada compra necesita al menos una unidad',
    );
  }

  // El piso es tan obligatorio como el techo: con menos compras que existencias hay filas que ningun
  // movimiento explica, y la reconstruccion las borra al reemplazar la proyeccion —el bench mediria
  // otro conjunto de datos y lo reportaria como exito—.
  if (movements > 0 && movements < rows) {
    throw new Error(
      `--movements=${movements} no alcanza para --rows=${rows}: cada existencia necesita al menos una ` +
        'compra que la explique, o la reconstruccion va a borrar las que no tengan',
    );
  }

  return { rows, quantity, articles, warehouses, movements };
}

/** La suma de las cantidades de las `rows` existencias: cada movimiento necesita al menos una unidad. */
function totalCapacity(rows, quantity) {
  let capacity = 0;

  for (let index = 0; index < rows; index += 1) {
    capacity += quantityOf(quantity, index);
  }

  return capacity;
}

/**
 * La cantidad de la existencia `index`, sin armar la fila entera: la comparten el stock y el historial.
 *
 * Sin `--quantity` es el reparto de 1 a 500 que el bench siempre sembro; con un valor, todas las
 * filas tienen esa cantidad, que es lo que una mezcla con salidas necesita para no quedarse sin stock.
 */
function quantityOf(quantity, index) {
  return quantity > 0 ? quantity : 1 + ((index * 37) % 500);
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
    warehouseId: warehouseIdOf(warehouseNumber + 1),
    lotId: lot(lotSlot, round),
    locationId: locationSlot === 0 ? null : locationIdsOf(warehouseNumber + 1)[locationSlot - 1],
    quantity: quantityOf(plan.quantity, index),
  };
}

function warehouseIdOf(warehouse) {
  return `WH-${warehouse}`;
}

function locationIdsOf(warehouse) {
  return Array.from(
    { length: LOCATIONS_PER_WAREHOUSE },
    (_, index) => `LOC-${warehouse}-${index + 1}`,
  );
}

/**
 * Las ubicaciones que la siembra deja en el directorio, por almacen: el bench las conoce por la misma
 * razon que la base —la tabla `location`—, asi que un traslado puede apuntar a cualquiera de ellas y
 * no solo a las que cayeron en el muestreo del registro.
 */
export function seededLocations(warehouses) {
  const byWarehouse = new Map();

  for (let warehouse = 1; warehouse <= warehouses; warehouse += 1) {
    byWarehouse.set(warehouseIdOf(warehouse), locationIdsOf(warehouse));
  }

  return byWarehouse;
}

function lot(lotSlot, round) {
  if (lotSlot === 0 && round === 0) {
    return null;
  }

  return round === 0 ? `LOT-${lotSlot}` : `LOT-${round}-${lotSlot}`;
}

/** Nulo si la tabla no existe todavia: es la diferencia entre una base vacia y cero filas. */
async function tableRowCount(pool, table) {
  const existing = await pool.query('select to_regclass($1) as table', [`public.${table}`]);

  if (existing.rows[0].table === null) {
    return null;
  }

  const counted = await pool.query(`select count(*) as rows from ${table}`);

  return Number(counted.rows[0].rows);
}

/** Solo las compras del sembrador: las que dejan las corridas del modo `engine` no cuentan. */
async function seededMovementRowCount(pool) {
  const existing = await pool.query("select to_regclass('public.movement') as table");

  if (existing.rows[0].table === null) {
    return null;
  }

  const counted = await pool.query('select count(*) as rows from movement where reference = $1', [
    SEEDED_REFERENCE,
  ]);

  return Number(counted.rows[0].rows);
}

/**
 * Deja la base del bench con exactamente `rows` existencias y `movements` compras que las explican.
 *
 * Se saltea cuando los dos conteos ya coinciden —sembrar 200 000 filas por corrida haria que nadie
 * corriera el bench dos veces— y `--reseed` la fuerza. Cuando siembra aplica el esquema entero: la
 * base del bench no guarda nada que no se pueda reconstruir, igual que la de los contratos.
 *
 * Las existencias y el historial salen de la misma historia generada: cada compra entra a la
 * identidad de su fila y las cantidades de una fila suman su cantidad, asi que reconstruir las
 * existencias desde el historial da exactamente lo sembrado y no hay inconsistencia que abortar.
 */
export async function seed(pool, plan, { reseed = false } = {}) {
  const existing = await tableRowCount(pool, 'stock');
  const existingMovements = await seededMovementRowCount(pool);

  if (!reseed && existing === plan.rows && existingMovements === plan.movements) {
    return { seeded: false, rows: existing, movements: existingMovements, elapsedMs: 0 };
  }

  const started = Date.now();

  await applySchema(pool);
  await seedWarehouses(pool, plan.warehouses);
  await seedStock(pool, plan);
  await seedMovements(pool, plan);

  return { seeded: true, rows: plan.rows, movements: plan.movements, elapsedMs: Date.now() - started };
}

async function seedWarehouses(pool, warehouses) {
  const ids = [];
  const names = [];

  for (let warehouse = 1; warehouse <= warehouses; warehouse += 1) {
    ids.push(warehouseIdOf(warehouse));
    names.push(`Almacen ${warehouse}`);
  }

  await pool.query(
    'insert into warehouse (company_id, id, name) select $1, * from unnest($2::text[], $3::text[])',
    [BENCH_COMPANY, ids, names],
  );

  // Las ubicaciones son tres por almacen: una fila por ubicacion alcanza y se lee mejor que un
  // `unnest` de un arreglo de arreglos, que Postgres aplana.
  for (let warehouse = 1; warehouse <= warehouses; warehouse += 1) {
    for (const locationId of locationIdsOf(warehouse)) {
      await pool.query(
        'insert into location (company_id, id, warehouse_id, segments, code) ' +
          'values ($1, $2, $3, $4, $5)',
        [
          BENCH_COMPANY,
          locationId,
          warehouseIdOf(warehouse),
          ['BENCH', String(locationId.at(-1))],
          locationId,
        ],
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
      `insert into stock (company_id, article_id, warehouse_id, lot_id, location_id, quantity)
       select $1, * from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[])`,
      [BENCH_COMPANY, articles, warehouses, lots, locations, quantities],
    );
  }
}

/**
 * Cuantos movimientos explica cada existencia.
 *
 * Reparto parejo —`movements / rows` a cada una, y una mas a las primeras— con dos limites: una
 * compra no puede partir una cantidad en mas partes que unidades tiene la fila, y la suma tiene que
 * dar exactamente `movements`. Lo que no entra por el reparto parejo se le suma a las primeras filas
 * que todavia tengan lugar, de izquierda a derecha, asi que el resultado es el mismo en cada corrida.
 */
function movementCounts(plan) {
  const counts = new Uint32Array(plan.rows);

  if (plan.movements === 0) {
    return counts;
  }

  const base = Math.floor(plan.movements / plan.rows);
  const extra = plan.movements % plan.rows;
  let assigned = 0;

  for (let index = 0; index < plan.rows; index += 1) {
    const wanted = base + (index < extra ? 1 : 0);
    const count = Math.min(wanted, quantityOf(plan.quantity, index));

    counts[index] = count;
    assigned += count;
  }

  let remaining = plan.movements - assigned;

  for (let index = 0; index < plan.rows && remaining > 0; index += 1) {
    const taken = Math.min(quantityOf(plan.quantity, index) - counts[index], remaining);

    counts[index] += taken;
    remaining -= taken;
  }

  if (remaining > 0) {
    throw new Error(
      `el reparto de ${plan.movements} movimientos sobre ${plan.rows} existencias no cierra: ` +
        'seedPlan tenia que haber rechazado el plan',
    );
  }

  return counts;
}

/** La parte `round` de una cantidad repartida en `count` compras: las primeras se llevan la unidad suelta. */
function part(quantity, count, round) {
  const base = Math.floor(quantity / count);

  return base + (round < quantity % count ? 1 : 0);
}

/**
 * Las compras, intercaladas por vuelta: la vuelta `n` lleva la compra `n` de cada existencia que
 * todavia tenga algo que comprar, asi que una pagina de 100 movimientos toca articulos y almacenes
 * distintos, como un historial de verdad, y no cien compras de la misma fila.
 */
async function seedMovements(pool, plan) {
  const counts = movementCounts(plan);
  const writer = movementBatch(pool);
  let active = [];

  for (let index = 0; index < plan.rows; index += 1) {
    if (counts[index] > 0) {
      active.push(index);
    }
  }

  let emitted = 0;

  for (let round = 0; active.length > 0; round += 1) {
    const next = [];

    for (const index of active) {
      const row = seedRow(plan, index);

      await writer.add({
        id: `MOV-BENCH-SEED-${emitted + 1}`,
        articleId: row.articleId,
        warehouseId: row.warehouseId,
        lotId: row.lotId,
        locationId: row.locationId,
        quantity: part(row.quantity, counts[index], round),
        occurredAt: new Date(FIRST_OCCURRED_AT + emitted * OCCURRED_AT_STEP_MS).toISOString(),
      });

      emitted += 1;

      if (counts[index] > round + 1) {
        next.push(index);
      }
    }

    active = next;
  }

  await writer.flush();
}

/** Tandas de `unnest` con siete arreglos: 5 000 compras por viaje, no una por viaje. */
function movementBatch(pool) {
  const batch = {
    ids: [],
    articles: [],
    warehouses: [],
    lots: [],
    locations: [],
    quantities: [],
    occurredAt: [],
  };

  const flush = async () => {
    if (batch.ids.length === 0) {
      return;
    }

    await pool.query(
      `insert into movement (company_id, id, article_id, reason, reference, destination_warehouse_id,
                             destination_lot_id, destination_location_id, quantity, occurred_at)
       select $1, id, article_id, 'purchase', $2, warehouse_id, lot_id, location_id, quantity,
              occurred_at
         from unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::int[],
                     $9::timestamptz[])
                as rows (id, article_id, warehouse_id, lot_id, location_id, quantity, occurred_at)`,
      [
        BENCH_COMPANY,
        SEEDED_REFERENCE,
        batch.ids,
        batch.articles,
        batch.warehouses,
        batch.lots,
        batch.locations,
        batch.quantities,
        batch.occurredAt,
      ],
    );

    for (const values of Object.values(batch)) {
      values.length = 0;
    }
  };

  return {
    add: async (movement) => {
      batch.ids.push(movement.id);
      batch.articles.push(movement.articleId);
      batch.warehouses.push(movement.warehouseId);
      batch.lots.push(movement.lotId);
      batch.locations.push(movement.locationId);
      batch.quantities.push(movement.quantity);
      batch.occurredAt.push(movement.occurredAt);

      if (batch.ids.length >= CHUNK) {
        await flush();
      }
    },
    flush,
  };
}
