import { MovementId, type Movement } from '../../domain/movement/index.js';
import type { Page, PageQuery } from '../shared/index.js';
import { PaginationRules } from '../shared/pagination/rules.js';
import type { MovementReader } from './ports.js';

export class MovementQueries {
  private constructor() {}

  /** La ausencia es una respuesta; una identidad invalida falla como error de dominio. */
  static async get(reader: MovementReader, id: string): Promise<Movement | null> {
    return reader.findById(new MovementId(id));
  }

  static async list(reader: MovementReader, query: PageQuery): Promise<Page<Movement>> {
    const limit = PaginationRules.limit(query.limit);
    const offset = PaginationRules.offset(query.offset);

    const found = await reader.list({ limit: limit + 1, offset });

    return { items: found.slice(0, limit), hasMore: found.length > limit };
  }
}
