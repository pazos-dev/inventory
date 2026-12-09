/**
 * Identidades reales sobre las que se arman las llamadas.
 *
 * Se muestrean una vez, al arrancar la corrida, y despues el driver las rota: pedir un muestreo
 * nuevo por llamada costaria un `order by random()` por operacion y la medicion seria del muestreo.
 * El tamano del pool escala con `--keys` y con `--concurrency` para que dos trabajadores no pidan
 * siempre la misma clave, y la rotacion evita que la carga se concentre en una sola fila caliente.
 */
export async function sampleIdentities(pool, { keys, concurrency, rows }) {
  const keyPoolSize = Math.min(rows, Math.max(keys * 25, concurrency * 20, 250));
  const registerPoolSize = Math.min(rows, Math.max(concurrency * 10, 100));

  const [sampled, sampledForRegister, warehouses] = await Promise.all([
    pool.query(
      `select article_id, warehouse_id, lot_id, location_id
         from stock
        order by random()
        limit $1`,
      [keyPoolSize],
    ),
    pool.query(
      `select article_id, warehouse_id, lot_id, location_id
         from stock
        order by random()
        limit $1`,
      [registerPoolSize],
    ),
    pool.query('select id from warehouse order by id'),
  ]);

  return {
    keys: sampled.rows.map(identity),
    pairs: uniquePairs(sampled.rows),
    articles: unique(sampled.rows.map((row) => row.article_id)),
    warehouses: warehouses.rows.map((row) => row.id),
    register: registerIdentities(sampledForRegister.rows),
  };
}

function identity(row) {
  return {
    articleId: row.article_id,
    warehouseId: row.warehouse_id,
    lotId: row.lot_id,
    locationId: row.location_id,
  };
}

function uniquePairs(rows) {
  const seen = new Map();

  for (const row of rows) {
    seen.set(`${row.article_id}|${row.warehouse_id}`, {
      articleId: row.article_id,
      warehouseId: row.warehouse_id,
    });
  }

  return [...seen.values()];
}

function unique(values) {
  return [...new Set(values)];
}

/**
 * Un registro por articulo: el catalogo falso devuelve una politica de lote por articulo, asi que el
 * articulo que se registra tiene que tener una sola identidad en el pool o la politica declarada
 * dejaria de corresponder al lote que el hecho manda.
 */
function registerIdentities(rows) {
  const seen = new Map();

  for (const row of rows) {
    if (!seen.has(row.article_id)) {
      seen.set(row.article_id, identity(row));
    }
  }

  return [...seen.values()];
}

/** Lo que el registro pregunta antes de abrir la transaccion: la ubicacion es de su almacen. */
export function knownLocations(identities) {
  return new Set(
    identities
      .filter((identity) => identity.locationId !== null)
      .map((identity) => `${identity.warehouseId}|${identity.locationId}`),
  );
}

/** Una ventana corrediza sobre el pool: cada llamada pide `size` valores distintos de la anterior. */
export function rotating(values, size) {
  let cursor = 0;

  return () => {
    const picked = [];

    for (let offset = 0; offset < size; offset += 1) {
      picked.push(values[(cursor + offset) % values.length]);
    }

    cursor = (cursor + 1) % values.length;

    return picked;
  };
}
