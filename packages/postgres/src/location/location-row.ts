import { Location } from '@pazos-dev/inventory-core';

/**
 * Columnas de `location` que el adaptador mapea. `code` no esta: se guarda derivado de los
 * segmentos para el indice unico y la entidad lo vuelve a derivar al construirse.
 *
 * Van listadas y no con `select *` para que lector y escritor lean la misma forma: una columna nueva
 * del esquema no cambia lo que el adaptador devuelve y el orden de las columnas deja de importar.
 *
 * `company_id` va primero porque encabeza la clave y acota toda consulta. La entidad no lo lleva: la
 * empresa es el alcance del motor, no un dato de la ubicacion.
 */
export const LOCATION_COLUMNS = 'company_id, id, warehouse_id, segments';

/** Fila cruda de `location`, sin interpretar. */
export type LocationRow = {
  readonly company_id: string;
  readonly id: string;
  readonly warehouse_id: string;
  readonly segments: readonly string[];
};

export function toLocation(row: LocationRow): Location {
  return new Location({
    id: row.id,
    warehouseId: row.warehouse_id,
    segments: row.segments,
  });
}
