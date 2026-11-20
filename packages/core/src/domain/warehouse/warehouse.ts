import type { CreateWarehouseDto } from './dto.js';
import { InvalidWarehouseNameError } from './errors.js';
import { isValidWarehouseName, normalizeWarehouseName } from './rules.js';
import { WarehouseId } from './value-objects/warehouse-id.js';

/**
 * Almacen: el lugar fisico o logico donde un articulo tiene existencia.
 *
 * Entidad: tiene identidad propia (dos almacenes con el mismo identificador son el mismo almacen,
 * aunque cambien de nombre) y valida en el constructor, asi un `Warehouse` que existe es valido.
 */
export class Warehouse {
  readonly id: WarehouseId;
  readonly name: string;

  constructor(dto: CreateWarehouseDto) {
    if (!isValidWarehouseName(dto.name)) {
      throw new InvalidWarehouseNameError('warehouse name must be a non-empty string');
    }

    this.id = new WarehouseId(dto.id);
    this.name = normalizeWarehouseName(dto.name);
    Object.freeze(this);
  }

  /** Igualdad por identidad: el nombre puede cambiar, la identidad no. */
  equals(other: Warehouse): boolean {
    return this.id.equals(other.id);
  }
}
