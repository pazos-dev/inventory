/**
 * Filas padre de las claves foraneas.
 *
 * Las suites de contrato hablan solo de su propio puerto, pero `location`, `movement`, `stock` y
 * `reservation` tienen claves foraneas contra `warehouse`. Un adaptador no siembra almacenes para
 * probar el lector de movimientos, asi que la prueba los crea por SQL: es el unico lugar donde el
 * fixture toca tablas que no son las que esta examinando.
 *
 * La empresa es parte de la clave y el alcance del motor, asi que el fixture la recibe: una fila
 * sembrada con otra empresa quedaria fuera del alcance del motor y el caso leeria vacio.
 */
export async function seedWarehouse(pool, company, id, name = id) {
  await pool.query(
    'insert into warehouse (company_id, id, name) values ($1, $2, $3) ' +
      'on conflict (company_id, id) do nothing',
    [company.value, id, name],
  );
}

export async function seedLocation(pool, company, { id, warehouseId, segments, code }) {
  await seedWarehouse(pool, company, warehouseId);
  await pool.query(
    'insert into location (company_id, id, warehouse_id, segments, code) ' +
      'values ($1, $2, $3, $4, $5) on conflict (company_id, id) do nothing',
    [company.value, id, warehouseId, segments, code],
  );
}
