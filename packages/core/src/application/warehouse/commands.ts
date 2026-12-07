import {
  Warehouse,
  WarehouseId,
  type CreateWarehouseDto,
  type UpdateWarehouseDto,
} from '../../domain/warehouse/index.js';
import type { LocationReader } from '../location/index.js';
import type { StockReader } from '../stock/index.js';
import { WarehouseInUseError } from './errors.js';
import type { WarehouseWriter } from './ports.js';

/** Repetir el alta no es un hecho nuevo: `idTaken` devuelve el almacen que ya estaba. */
export type WarehouseCreation =
  | { readonly status: 'created'; readonly warehouse: Warehouse }
  | { readonly status: 'idTaken'; readonly warehouse: Warehouse };

export class WarehouseCommands {
  private constructor() {}

  static async create(
    writer: WarehouseWriter,
    dto: CreateWarehouseDto,
  ): Promise<WarehouseCreation> {
    const warehouse = new Warehouse(dto);

    const insertion = await writer.insert(warehouse);
    if (insertion.status === 'idTaken') {
      return { status: 'idTaken', warehouse: insertion.warehouse };
    }

    return { status: 'created', warehouse };
  }

  /**
   * La identidad no se cambia: el DTO de cambio lleva el id para encontrar el almacen y solo el
   * nombre como dato nuevo.
   */
  static async update(
    writer: WarehouseWriter,
    dto: UpdateWarehouseDto,
  ): Promise<Warehouse | null> {
    const warehouse = new Warehouse(dto);

    // El booleano dice si el almacen existia, no si cambio algo: repetir los mismos datos lo devuelve.
    return (await writer.update(warehouse)) ? warehouse : null;
  }

  /**
   * Borra el almacen, salvo que todavia guarde existencias o ubicaciones.
   *
   * Las dos preguntas se hacen siempre, aunque la primera ya lo impida: el error nombra todo lo que
   * el almacen guarda, y para eso hay que saber las dos respuestas. La identidad se valida antes de
   * preguntar, y se pregunta antes de borrar porque el adaptador no puede ver lo que hay dentro.
   */
  static async remove(
    stocks: StockReader,
    locations: LocationReader,
    writer: WarehouseWriter,
    id: string,
  ): Promise<boolean> {
    const warehouseId = new WarehouseId(id);
    const [hasStock, hasLocations] = await Promise.all([
      stocks.existsInWarehouse(warehouseId),
      locations.existsInWarehouse(warehouseId),
    ]);

    if (hasStock || hasLocations) {
      throw WarehouseInUseError.stillHolds(
        warehouseId,
        hasStock && hasLocations ? 'both' : hasStock ? 'stock' : 'locations',
      );
    }

    return writer.delete(warehouseId);
  }
}
