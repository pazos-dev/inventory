import { Warehouse, WarehouseId, type CreateWarehouseDto } from '../../domain/warehouse/index.js';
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

  /** La identidad no se cambia: el DTO de alta describe al almacen completo. */
  static async update(
    writer: WarehouseWriter,
    dto: CreateWarehouseDto,
  ): Promise<Warehouse | null> {
    const warehouse = new Warehouse(dto);

    // El booleano dice si el almacen existia, no si cambio algo: repetir los mismos datos lo devuelve.
    return (await writer.update(warehouse)) ? warehouse : null;
  }

  static async remove(writer: WarehouseWriter, id: string): Promise<boolean> {
    return writer.delete(new WarehouseId(id));
  }
}
