import { Warehouse } from '@pazos-dev/inventory-core';

/**
 * Columnas de `warehouse` que el adaptador mapea. Van listadas y no con `select *` para que lector y
 * escritor lean la misma forma: una columna nueva del esquema no cambia lo que el adaptador devuelve
 * y el orden de las columnas deja de importar.
 */
export const WAREHOUSE_COLUMNS = 'id, name';

/** Fila cruda de `warehouse`, sin interpretar. */
export type WarehouseRow = {
  readonly id: string;
  readonly name: string;
};

export function toWarehouse(row: WarehouseRow): Warehouse {
  return new Warehouse({ id: row.id, name: row.name });
}
