/**
 * Filas padre de las claves foraneas.
 *
 * Las suites de contrato hablan solo de su propio puerto, pero `location`, `movement`, `stock` y
 * `reservation` tienen claves foraneas contra `warehouse`. Un adaptador no siembra almacenes para
 * probar el lector de movimientos, asi que la prueba los crea por SQL: es el unico lugar donde el
 * fixture toca tablas que no son las que esta examinando.
 */
export async function seedWarehouse(pool, id, name = id) {
  await pool.query(
    'insert into warehouse (id, name) values ($1, $2) on conflict (id) do nothing',
    [id, name],
  );
}

export async function seedLocation(pool, { id, warehouseId, segments, code }) {
  await seedWarehouse(pool, warehouseId);
  await pool.query(
    'insert into location (id, warehouse_id, segments, code) values ($1, $2, $3, $4) on conflict (id) do nothing',
    [id, warehouseId, segments, code],
  );
}
