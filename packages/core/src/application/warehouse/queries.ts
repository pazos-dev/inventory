import { WarehouseId, type Warehouse } from '../../domain/warehouse/index.js';
import type { Page, PageQuery } from '../shared/index.js';
import { PaginationRules } from '../shared/pagination/rules.js';
import type { WarehouseReader } from './ports.js';

export class WarehouseQueries {
  private constructor() {}

  /** La ausencia es una respuesta; una identidad invalida falla como error de dominio. */
  static async get(reader: WarehouseReader, id: string): Promise<Warehouse | null> {
    return reader.findById(new WarehouseId(id));
  }

  static async list(reader: WarehouseReader, query: PageQuery): Promise<Page<Warehouse>> {
    const limit = PaginationRules.limit(query.limit);
    const offset = PaginationRules.offset(query.offset);

    const found = await reader.list({ limit: limit + 1, offset });

    return { items: found.slice(0, limit), hasMore: found.length > limit };
  }
}
