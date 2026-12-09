/**
 * Datos crudos con los que se crea un almacen.
 *
 * Primitivos porque es el borde: los arma el adaptador desde JSON, SQL o un formulario. La
 * entidad valida y convierte cada campo en su objeto de valor.
 */
export interface CreateWarehouseDto {
  readonly id: string;
  readonly name: string;
}

/**
 * Datos con los que se cambia un almacen.
 *
 * Solo lleva el nombre como dato nuevo: el id esta para encontrar el almacen, no para cambiarlo, y
 * un almacen con otro id es otro almacen, no el mismo renombrado.
 */
export interface UpdateWarehouseDto {
  readonly id: string;
  readonly name: string;
}
