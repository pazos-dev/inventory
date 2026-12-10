import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';

import { Movement, Warehouse, WarehouseId } from '@pazos-dev/inventory-core';

import { InventoryDb } from '../dist/index.js';
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from './support/database.mjs';

// Aislamiento entre empresas, probado por la superficie publica del motor.
//
// La prueba mide las dos capas. Los casos que corren como el dueno de las tablas miden el filtro
// explicito de cada consulta —RLS no alcanza al dueno salvo `force`—, y los que entran con
// `set local role` miden la politica, que es la red de abajo. El aislamiento con el rol de la
// aplicacion, que es el que usa un despliegue de verdad, esta en `isolation-app-role.test.mjs`.

const ALFA = 'iso-alfa';
const BETA = 'iso-beta';
const APP_ROLE = 'inventory_iso_app';

const pool = createPool();
const alfa = InventoryDb.fromPool(pool, ALFA, { applicationRole: TEST_APPLICATION_ROLE });
const beta = InventoryDb.fromPool(pool, BETA, { applicationRole: TEST_APPLICATION_ROLE });
const system = InventoryDb.fromPoolSystem(pool);

/**
 * Corre el trabajo con el rol de la aplicacion adentro de una transaccion.
 *
 * Los puertos se unen al alcance abierto, asi que el rol sigue puesto mientras consultan. Fuera de
 * una transaccion el rol volveria atras antes de la primera consulta y la prueba mediria al dueno.
 */
function asApp(scope, work) {
  return scope.session.transaction(undefined, async () => {
    await scope.session.query(`set local role ${APP_ROLE}`);

    return work();
  });
}

before(async () => {
  await resetDatabase(pool);

  const { rows } = await pool.query('select rolsuper from pg_roles where rolname = current_user');

  assert.equal(
    rows[0]?.rolsuper,
    true,
    'la prueba de aislamiento necesita crear el rol de la aplicacion: apunta DATABASE_URL al ' +
      'cluster descartable del paquete, o a una base donde puedas crear roles',
  );

  // El rol no se borra y se vuelve a crear: sus privilegios viven fuera de las tablas y `drop role`
  // falla mientras los tenga. Crear de nuevo es idempotente y los `grant` no se acumulan.
  await pool.query(`do $$ begin
    if not exists (select from pg_roles where rolname = '${APP_ROLE}') then
      create role ${APP_ROLE} nologin;
    end if;
  end $$`);
  await pool.query(`grant usage on schema public to ${APP_ROLE}`);
  await pool.query(
    `grant select, insert, update, delete on
       warehouse, location, movement, stock, stock_minimum, reservation
     to ${APP_ROLE}`,
  );
  await pool.query(`grant usage, select on all sequences in schema public to ${APP_ROLE}`);
});

after(async () => {
  await pool.end();
});

test('two companies hold the same warehouse id and each engine sees only its own', async () => {
  await resetDatabase(pool);

  // El mismo codigo en las dos empresas: `ALM-1` es un codigo de cada una, no del sistema.
  await alfa.warehouses.writer.insert(new Warehouse({ id: 'ALM-1', name: 'Almacen de alfa' }));
  await beta.warehouses.writer.insert(new Warehouse({ id: 'ALM-1', name: 'Almacen de beta' }));

  const fromAlfa = await alfa.warehouses.reader.findById(new WarehouseId('ALM-1'));
  const fromBeta = await beta.warehouses.reader.findById(new WarehouseId('ALM-1'));

  assert.equal(fromAlfa?.name, 'Almacen de alfa');
  assert.equal(fromBeta?.name, 'Almacen de beta');
});

test('the list of one company never carries a row of the other', async () => {
  await resetDatabase(pool);

  await alfa.warehouses.writer.insert(new Warehouse({ id: 'ALM-A', name: 'Alfa' }));
  await beta.warehouses.writer.insert(new Warehouse({ id: 'ALM-B', name: 'Beta' }));

  const listedByAlfa = await alfa.warehouses.reader.list({ limit: 10, offset: 0 });
  const listedByBeta = await beta.warehouses.reader.list({ limit: 10, offset: 0 });

  assert.deepEqual(
    listedByAlfa.map((warehouse) => warehouse.id.value),
    ['ALM-A'],
  );
  assert.deepEqual(
    listedByBeta.map((warehouse) => warehouse.id.value),
    ['ALM-B'],
  );
});

test('a connection that is not the owner reads nothing without a company', async () => {
  await resetDatabase(pool);

  await alfa.warehouses.writer.insert(new Warehouse({ id: 'ALM-A', name: 'Alfa' }));

  // La politica compara contra `app.company_id`; sin el ajuste la comparacion da nulo y no pasa
  // ninguna fila. Es el modo de fallar que se elige a proposito: cerrado, no abierto.
  const { n } = await asApp(system, async () => {
    const { rows } = await system.session.query('select count(*)::int as n from warehouse');

    return rows[0];
  });

  assert.equal(n, 0);
});

test('an engine without a company does not write a row that would belong to nobody', async () => {
  await resetDatabase(pool);

  await assert.rejects(
    () => system.warehouses.writer.insert(new Warehouse({ id: 'ALM-X', name: 'Sin empresa' })),
    /no company scope/,
  );

  const { rows } = await pool.query('select count(*)::int as n from warehouse');
  assert.equal(rows[0].n, 0);
});

test('a movement cannot name warehouses of two companies', async () => {
  await resetDatabase(pool);

  await alfa.warehouses.writer.insert(new Warehouse({ id: 'ALM-A', name: 'Alfa' }));
  await alfa.warehouses.writer.insert(new Warehouse({ id: 'ALM-A2', name: 'Alfa 2' }));
  await beta.warehouses.writer.insert(new Warehouse({ id: 'ALM-B', name: 'Beta' }));

  const insert = (origin, destination) =>
    pool.query(
      `insert into movement
         (company_id, id, article_id, reason, origin_warehouse_id, destination_warehouse_id,
          quantity, occurred_at)
       values ($1, $2, 'ART-1', 'adjustment', $3, $4, 1, now())`,
      [ALFA, `MOV-${origin}-${destination}`, origin, destination],
    );

  // Control: el traslado dentro de la empresa entra. Sin esto la prueba pasaria con una clave
  // foranea rota para todos y no diria nada del cruce.
  await insert('ALM-A', 'ALM-A2');

  await assert.rejects(
    () => insert('ALM-A', 'ALM-B'),
    (error) => error.code === '23503',
  );
});

test('the movement of one company is invisible to the other', async () => {
  await resetDatabase(pool);

  await alfa.warehouses.writer.insert(new Warehouse({ id: 'ALM-A', name: 'Alfa' }));

  const movement = new Movement({
    id: 'MOV-ALFA',
    articleId: 'ART-1',
    reason: 'purchase',
    destinationWarehouseId: 'ALM-A',
    quantity: 5,
    occurredAt: new Date('2026-01-01T00:00:00Z'),
  });

  assert.equal((await alfa.movements.writer.insert(movement)).status, 'inserted');
  assert.equal(await beta.movements.reader.findById(movement.id), null);
  assert.deepEqual(await beta.movements.reader.findByArticle(movement.articleId, { limit: 10, offset: 0 }), []);
});

test('a catalogue that answers for another company is refused before it answers', async () => {
  await resetDatabase(pool);

  // El catalogo de articulos es de otro motor y el inventario no le pasa la empresa: si el inyectado
  // responde por otra, la pregunta por un id cae en el catalogo equivocado. Se descubre al armar.
  const foreign = {
    company: beta.session.requireCompany(),
    describe: async () => ({ exists: true, lotPolicy: 'none' }),
  };

  assert.throws(
    () => alfa.movementDependencies(foreign),
    (error) => error.name === 'CatalogScopeMismatchError',
  );

  // Y el de la misma empresa arma sin ruido: el guardia rechaza el ajeno, no cualquier catalogo.
  assert.ok(alfa.movementDependencies({ ...foreign, company: alfa.session.requireCompany() }));
});

test('a company-scoped engine cannot work for another company', async () => {
  await resetDatabase(pool);

  // La puerta que usa la reconstruccion global para recorrer empresas: abrir una transaccion acotada
  // a una. Una instancia que ya tiene empresa no puede, o el alcance volveria a ser algo que se
  // declara en cualquier llamada.
  await assert.rejects(
    () =>
      alfa.session.transaction(undefined, () => undefined, false, beta.session.requireCompany()),
    /cannot work for/,
  );
});

test('the global rebuild refuses a connection the policies do reach', async () => {
  await resetDatabase(pool);

  await alfa.warehouses.writer.insert(new Warehouse({ id: 'ALM-A', name: 'Alfa' }));

  // Sobre una conexion sujeta a RLS la enumeracion de empresas devuelve cero filas, y una base vacia
  // se ve igual: el silencio se corta antes, con el rol que hay, no con lo que devuelve la consulta.
  await assert.rejects(
    () =>
      asApp(system, () => system.rebuildAll()),
    /row level policies do not reach/,
  );
});
