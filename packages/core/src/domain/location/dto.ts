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
