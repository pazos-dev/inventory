import { Location } from '@pazos-dev/inventory-core';

/**
 * Columnas de `location` que el adaptador mapea. `code` no esta: se guarda derivado de los
 * segmentos para el indice unico y la entidad lo vuelve a derivar al construirse.
 */
export type LocationRow = {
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
