import { LocationId, type Location } from '../../domain/location/index.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { Page, PageQuery } from '../shared/index.js';
import { PaginationRules } from '../shared/pagination/rules.js';
import type { LocationReader } from './ports.js';

export class LocationQueries {
  private constructor() {}

  /** La ausencia es una respuesta; una identidad invalida falla como error de dominio. */
  static async get(reader: LocationReader, id: string): Promise<Location | null> {
    return reader.findById(new LocationId(id));
  }

  /** El almacen se valida antes de pedir la pagina: sin almacen valido no hay que listar. */
  static async listByWarehouse(
    reader: LocationReader,
    warehouseId: string,
    query: PageQuery,
  ): Promise<Page<Location>> {
    const warehouse = new WarehouseId(warehouseId);
    const limit = PaginationRules.limit(query.limit);
    const offset = PaginationRules.offset(query.offset);

    const found = await reader.listByWarehouse(warehouse, { limit: limit + 1, offset });

    return { items: found.slice(0, limit), hasMore: found.length > limit };
  }

  /**
   * El almacen y el cursor se validan antes de pedir la pagina: sin almacen valido no hay que listar y
   * un cursor que no es una identidad es un pedido mal armado.
   */
  static async listByWarehouseAfter(
    reader: LocationReader,
    warehouseId: string,
    after: string | null,
    limit: number,
  ): Promise<Page<Location>> {
    const warehouse = new WarehouseId(warehouseId);
    const pageSize = PaginationRules.limit(limit);
    const cursor = after === null ? null : new LocationId(after);

    const found = await reader.listByWarehouseAfter(warehouse, cursor, pageSize + 1);

    return { items: found.slice(0, pageSize), hasMore: found.length > pageSize };
  }
}
