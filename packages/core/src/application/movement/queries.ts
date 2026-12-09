import { MovementError, MovementId, type Movement } from '../../domain/movement/index.js';
import { MovementRules } from '../../domain/movement/rules.js';
import { ArticleId } from '../../domain/shared/index.js';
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

  /**
   * Todos los movimientos de una referencia, en cualquier motivo.
   *
   * La referencia se lee con la misma regla del registro —recortada y no vacia—: buscar
   * `'  SALE-9  '` es buscar `'SALE-9'`, y un texto en blanco no es una referencia que pueda existir.
   */
  static async byReference(
    reader: MovementReader,
    reference: string,
  ): Promise<readonly Movement[]> {
    const normalized = MovementRules.reference(reference);

    if (normalized === null) {
      throw MovementError.invalidReference();
    }

    return reader.findByReference(normalized);
  }

  /** `offset` pagina el historial de ese articulo: el caso de uso pide `limit + 1` y recorta. */
  static async byArticle(
    reader: MovementReader,
    articleId: string,
    query: PageQuery,
  ): Promise<Page<Movement>> {
    const article = new ArticleId(articleId);
    const limit = PaginationRules.limit(query.limit);
    const offset = PaginationRules.offset(query.offset);

    const found = await reader.findByArticle(article, { limit: limit + 1, offset });

    return { items: found.slice(0, limit), hasMore: found.length > limit };
  }
}
