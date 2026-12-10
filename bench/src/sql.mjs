// El SQL de este archivo esta copiado, texto por texto, de
// `packages/postgres/src/stock/pg-stock-reader.ts`. Tiene que seguir siendo el mismo: si el adaptador
// cambia su consulta, esto se cambia con el, o la medicion deja de describir lo que el adaptador
// manda a Postgres. El bench no importa el archivo del adaptador a proposito —mide el SQL y el
// protocolo, no un metodo de TypeScript— y por eso la copia se mantiene a mano.
//
// Cada consulta lleva la empresa adelante, como la del adaptador: el bench simula una sola empresa y
// el primer predicado es el mismo que el adaptador manda en produccion, asi que lo que se mide es la
// consulta completa y no una version sin alcance.
import { BENCH_COMPANY } from './database.mjs';

/** `SELECT_STOCK` del adaptador: las columnas se nombran una por una, nunca `select *`. */
export const SELECT_STOCK = 'select article_id, warehouse_id, lot_id, location_id, quantity from stock';

/** `PgStockReader.findMany`: las claves completas en cuatro arreglos, con `is not distinct from`. */
export const FIND_MANY = `${SELECT_STOCK}
        where stock.company_id = $1
          and stock.article_id = any($2::text[])
          and stock.warehouse_id = any($3::text[])
          and exists (
            select 1
            from unnest($2::text[], $3::text[], $4::text[], $5::text[])
              as asked (article_id, warehouse_id, lot_id, location_id)
            where asked.article_id = stock.article_id
              and asked.warehouse_id = stock.warehouse_id
              and asked.lot_id is not distinct from stock.lot_id
              and asked.location_id is not distinct from stock.location_id
          )`;

/** `PgStockReader.findByPairs`: todos los pares en un solo viaje. */
export const FIND_BY_PAIRS = `${SELECT_STOCK}
        where stock.company_id = $1
          and exists (
            select 1
            from unnest($2::text[], $3::text[]) as asked (article_id, warehouse_id)
            where asked.article_id = stock.article_id
              and asked.warehouse_id = stock.warehouse_id
          )`;

/**
 * `PgStockReader.findByArticle` sin filtros. El adaptador agrega `and warehouse_id = $n` y
 * `and location_id = $n` cuando el filtro viene, en ese orden; el bench corre la forma pelada, que es
 * la que el caso de uso pide cuando no hay filtro.
 */
export const FIND_BY_ARTICLE = `${SELECT_STOCK} where company_id = $1 and article_id = $2`;

/** `PgStockReader.existsInWarehouse`: la pregunta es por la fila, no por la cantidad. */
export const EXISTS_IN_WAREHOUSE =
  'select exists (select 1 from stock where company_id = $1 and warehouse_id = $2) as present';

export function findManyValues(keys) {
  return [
    BENCH_COMPANY,
    keys.map((key) => key.articleId),
    keys.map((key) => key.warehouseId),
    keys.map((key) => key.lotId),
    keys.map((key) => key.locationId),
  ];
}

export function findByPairsValues(pairs) {
  return [
    BENCH_COMPANY,
    pairs.map((pair) => pair.articleId),
    pairs.map((pair) => pair.warehouseId),
  ];
}

/**
 * `EXPLAIN (ANALYZE, BUFFERS)` de cada consulta del lector, con las mismas claves que usaria la
 * carga. Se ejecuta de verdad —`ANALYZE`— pero son lecturas, asi que no ensucian la base.
 */
export async function explainAll(pool, { keys, pairs, articleId, warehouseId }) {
  const plans = [
    [FIND_MANY, findManyValues(keys), `findMany (${keys.length} claves)`],
    [FIND_BY_PAIRS, findByPairsValues(pairs), `findByPairs (${pairs.length} pares)`],
    [FIND_BY_ARTICLE, [BENCH_COMPANY, articleId], 'findByArticle'],
    [EXISTS_IN_WAREHOUSE, [BENCH_COMPANY, warehouseId], 'existsInWarehouse'],
  ];

  for (const [sql, values, title] of plans) {
    const { rows } = await pool.query(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, values);

    console.log(`\n=== ${title}`);
    for (const row of rows) {
      console.log(row['QUERY PLAN']);
    }
  }
}
