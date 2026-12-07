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
}
