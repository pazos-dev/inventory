/**
 * Datos crudos con los que se crea una ubicacion fisica.
 *
 * El almacen al que pertenece es parte del dato, pero la identidad es el id. La forma exacta viaja
 * como segmentos ordenados y no como codigo: el codigo se deriva de ellos.
 */
export interface CreateLocationDto {
  readonly id: string;
  readonly warehouseId: string;
  readonly segments: readonly string[];
}

/**
 * Datos con los que se cambia una ubicacion.
 *
 * No lleva el almacen a proposito: moverla de almacen dejaria las existencias y los efectos de los
 * movimientos apuntando al almacen viejo con el mismo id. El almacen es parte de lo que la ubicacion
 * significa, no un campo editable.
 */
export interface UpdateLocationDto {
  readonly id: string;
  readonly segments: readonly string[];
}
