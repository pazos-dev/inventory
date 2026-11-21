import type { CreateWarehouseDto } from './dto.js';
import { WarehouseRules } from './rules.js';
import { WarehouseId } from './value-objects/warehouse-id.js';

/**
 * Almacen: el lugar fisico o logico donde un articulo tiene existencia.
 *
 * Entidad: tiene identidad propia (dos almacenes con el mismo identificador son el mismo almacen,
 * aunque cambien de nombre). El constructor solo asigna; la regla del nombre valida o falla.
 */
export class Warehouse {
  readonly id: WarehouseId;
  readonly name: string;

  constructor(dto: CreateWarehouseDto) {
    this.id = new WarehouseId(dto.id);
    this.name = WarehouseRules.name(dto.name);
    Object.freeze(this);
  }

  /** Igualdad por identidad: el nombre puede cambiar, la identidad no. */
  equals(other: Warehouse): boolean {
    return this.id.equals(other.id);
  }
}
