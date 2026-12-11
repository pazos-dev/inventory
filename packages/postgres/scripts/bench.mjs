import { Pool } from 'pg';

import { CompanyId, ArticleId, LocationId, LotId, Quantity, WarehouseId } from '@pazos-dev/inventory-core';

import {
  FIRST_ENTRY_ORDER_SQL,
  PgLotArrivalReader,
  PgSession,
  PgStockReader,
  PgStockRepository,
} from '../dist/index.js';
import { ensureDatabase } from './ensure-database.mjs';
import { readSchemaSql } from './schema-sql.mjs';

// Un banco de pruebas reproducible para las consultas que la feature de disponible agrego.
//
// Vive en su propia base —`inventory_bench`, hermana de la de los contratos— porque el sembrado es de
// millones de filas y las suites truncan la suya en cada caso. Se crea y se tira desde aca:
//
//   node scripts/bench.mjs            # 1.000.000 de movimientos
//   node scripts/bench.mjs 5000000    # otra escala
//
// Mide lo que el adaptador realmente ejecuta, con reloj de pared, y ademas pide el plan con
// `EXPLAIN (ANALYZE, BUFFERS)` para que el numero venga con su forma.

const COMPANY = 'bench';
const WAREHOUSE = 'WH-BENCH';
const LOCATION = 'LOC-BENCH';
const ARTICLE = 'ART-BENCH';
const LOTS = 500;
const RESERVATIONS = 200;
const RUNS = Number(process.env.BENCH_RUNS ?? 5);

const movements = Number(process.argv[2] ?? 1_000_000);
const benchUrl = ensureDatabase().replace(/\/[^/]+$/, '/inventory_bench');

function line(label, value) {
  console.log(`${label.padEnd(46)} ${value}`);
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  // Con una cantidad par de muestras la mediana es el promedio de las dos del medio, no la de arriba.
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function timed(run) {
  const samples = [];

  for (let index = 0; index < RUNS; index += 1) {
    const started = process.hrtime.bigint();
    await run();
    samples.push(Number(process.hrtime.bigint() - started) / 1_000_000);
  }

  return `${median(samples).toFixed(1)} ms (mediana de ${RUNS}; min ${Math.min(...samples).toFixed(1)})`;
}

async function plan(pool, sql, parameters = []) {
  const { rows } = await pool.query(`explain (analyze, buffers, format text) ${sql}`, parameters);
  const text = rows.map((row) => row['QUERY PLAN']);

  return text.filter((row) => /Scan|Sort|Aggregate|Index|Execution Time/.test(row)).join('\n    ');
}

async function resetDatabase() {
  const admin = new Pool({ connectionString: ensureDatabase(), max: 1 });
  await admin.query('drop database if exists inventory_bench with (force)');
  await admin.query('create database inventory_bench');
  await admin.end();
}

async function seed(pool) {
  await pool.query(readSchemaSql());
  await pool.query(
    `insert into warehouse (company_id, id, name) values ($1, $2, 'Bench')`,
    [COMPANY, WAREHOUSE],
  );
  await pool.query(
    `insert into location (company_id, id, warehouse_id, segments, code)
     values ($1, $2, $3, array['Bench'], 'LOC-BENCH')`,
    [COMPANY, LOCATION, WAREHOUSE],
  );

  // Los lotes entran repartidos en el historial y **no se repiten**: el tramo de cada uno se deriva
  // de la escala pedida, asi que la identidad de un lote sigue siendo unica a cualquier cantidad de
  // movimientos. Si el tramo fuera una constante, con mas historial los codigos se reciclarian y el
  // banco sembraria justo la reentrada que el catalogo no permite.
  const blockSize = Math.max(1, Math.ceil(movements / LOTS));

  const started = process.hrtime.bigint();
  await pool.query(
    `insert into movement (company_id, id, article_id, reason, destination_warehouse_id,
                           destination_lot_id, quantity, occurred_at)
     select $1, 'MOV-' || g, $2, 'purchase', $3, 'LOT-' || (((g - 1) / $5) + 1), 1,
            '2026-01-01T00:00:00Z'::timestamptz
       from generate_series(1, $4) g`,
    [COMPANY, ARTICLE, WAREHOUSE, movements, blockSize],
  );
  const seeding = Number(process.hrtime.bigint() - started) / 1_000_000;

  // La identidad de un lote no se repite: si el tramo se rompiera, el banco sembraria la reentrada
  // que el catalogo no permite y las mediciones dejarian de describir el caso real. Se afirma aca en
  // vez de confiar en el calculo.
  const { rows: lotCountRows } = await pool.query(
    'select count(distinct destination_lot_id)::int as lots from movement',
  );
  const expected = Math.min(LOTS, movements);
  if (lotCountRows[0].lots !== expected) {
    throw new Error(`el sembrado dejo ${lotCountRows[0].lots} lotes y esperaba ${expected}`);
  }

  await pool.query(
    `insert into stock (company_id, article_id, warehouse_id, lot_id, location_id, quantity, version)
     select $1, $2, $3, 'LOT-' || g, $4, 10, 1 from generate_series(1, $5) g`,
    [COMPANY, ARTICLE, WAREHOUSE, LOCATION, LOTS],
  );
  await pool.query(
    `insert into reservation (company_id, id, article_id, warehouse_id, lot_id, location_id,
                              quantity, status, reference, expires_at)
     select $1, 'RSV-' || g, $2, $3, 'LOT-' || (g + 1), null, 1, 'active', 'REF-' || g, null
       from generate_series(1, $4) g`,
    [COMPANY, ARTICLE, WAREHOUSE, RESERVATIONS],
  );

  return seeding;
}

async function main() {
  await resetDatabase();

  const pool = new Pool({ connectionString: benchUrl, max: 8 });
  const seeding = await seed(pool);

  const session = new PgSession(pool, new CompanyId(COMPANY), 'not-checked');
  const arrivals = new PgLotArrivalReader(session);
  const stocks = new PgStockReader(session);
  const repository = new PgStockRepository(session);

  const pair = { articleId: new ArticleId(ARTICLE), warehouseId: new WarehouseId(WAREHOUSE) };
  const keys = Array.from({ length: LOTS }, (_, index) => ({
    articleId: pair.articleId,
    warehouseId: pair.warehouseId,
    lotId: new LotId(`LOT-${index + 1}`),
  }));

  if (process.env.BENCH_SEED_ONLY === '1') {
    console.log(`sembrado: ${movements} movimientos en ${seeding.toFixed(0)} ms`);
    await pool.end();
    return;
  }

  const { rows: counted } = await pool.query(
    'select count(*)::int as movements, (select count(*)::int from stock) as stocks from movement',
  );

  console.log(`\n${movements.toLocaleString('en-US')} movimientos sembrados en ${seeding.toFixed(0)} ms`);
  line('filas', `movement ${counted[0].movements}, stock ${counted[0].stocks}, ${LOTS} lotes, ${RESERVATIONS} reservas`);
  line('indices', 'movement_lot_arrival, stock (unico), reservation_active_pair');
  console.log('');

  line('firstEntryOrder (500 lotes)', await timed(() => arrivals.firstEntryOrder(keys)));
  console.log(`    ${await plan(pool, FIRST_ENTRY_ORDER_SQL.withLot, [
    COMPANY,
    keys.map((key) => key.articleId.value),
    keys.map((key) => key.warehouseId.value),
    keys.map((key) => key.lotId.value),
  ])}\n`);

  const stockKey = { ...keys[0], locationId: new LocationId(LOCATION) };

  line('findByPairs (el par entero, 500 lotes)', await timed(() => stocks.findByPairs([pair])));
  line('findByArticleAfter (pagina de 101)', await timed(() =>
    stocks.findByArticleAfter(pair.articleId, null, 101)));
  line('findMany (una clave)', await timed(() => stocks.findMany([stockKey])));

  line('saveMany (lee y escribe 1 fila)', await timed(async () => {
    const [current] = await stocks.findMany([stockKey]);
    await repository.saveMany([current.increase(new Quantity(1))]);
  }));
  line('replaceAll (lectura de versiones + reemplazo)', await timed(async () => {
    const current = await stocks.findByPairs([pair]);
    await repository.replaceAll(current);
  }));

  const { rows: after } = await pool.query(
    'select min(version) as low, max(version) as high from stock',
  );
  line('versiones despues de las corridas', `${after[0].low} .. ${after[0].high}`);

  await pool.end();
}

await main();
