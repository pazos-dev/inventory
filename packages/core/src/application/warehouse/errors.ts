import type { WarehouseId } from '../../domain/warehouse/index.js';
import { ApplicationError } from '../shared/errors/application-error.js';

/** Lo que el almacen todavia guarda: existencias, ubicaciones o las dos cosas. */
export type WarehouseContents = 'stock' | 'locations' | 'both';

/**
 * El almacen todavia guarda algo, asi que no se puede borrar.
 *
 * Borrarlo dejaria existencias y ubicaciones apuntando a un almacen que ya no esta. Lo decide el caso
 * de uso y no el dominio porque las dos cosas se leen por puertos, y el error nombra que lo impide:
 * `stock`, `locations` o `both`.
 */
export class WarehouseInUseError extends ApplicationError {
  readonly warehouseId: WarehouseId;
  readonly holds: WarehouseContents;

  private constructor(
    message: string,
    name: string,
    warehouseId: WarehouseId,
    holds: WarehouseContents,
  ) {
    super(message, name);
    this.warehouseId = warehouseId;
    this.holds = holds;
  }

  static stillHolds(warehouseId: WarehouseId, holds: WarehouseContents): WarehouseInUseError {
    const described = holds === 'both' ? 'stock and locations' : holds;

    return new WarehouseInUseError(
      `the warehouse ${warehouseId.value} still holds ${described}`,
      'WarehouseInUseError',
      warehouseId,
      holds,
    );
  }
}
