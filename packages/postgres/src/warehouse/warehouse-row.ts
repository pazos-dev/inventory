import { Warehouse } from '@pazos-dev/inventory-core';

/**
 * Columnas de `warehouse` que el adaptador mapea. Se nombran una vez para que lector y escritor
 * lean la misma forma y ninguna consulta termine dependiendo del orden de las columnas.
 */
export type WarehouseRow = {
  readonly id: string;
  readonly name: string;
};

export function toWarehouse(row: WarehouseRow): Warehouse {
  return new Warehouse({ id: row.id, name: row.name });
}
