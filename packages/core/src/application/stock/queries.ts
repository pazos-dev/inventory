import { ArticleId } from '../../domain/shared/index.js';
import { StockRules } from '../../domain/stock/rules.js';
import type { Stock } from '../../domain/stock/index.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { StockReader } from './ports.js';

export class StockQueries {
  private constructor() {}

  /**
   * La ausencia es una respuesta; una identidad invalida falla como error de dominio.
   *
   * `lotId` ausente o `null` es la existencia sin lote, que es una identidad valida y distinta de
   * las que si tienen lote.
   */
  static async get(
    reader: StockReader,
    key: { articleId: string; warehouseId: string; lotId?: string | null },
  ): Promise<Stock | null> {
    const found = await reader.findMany([
      {
        articleId: new ArticleId(key.articleId),
        warehouseId: new WarehouseId(key.warehouseId),
        lotId: StockRules.lotOrNull(key.lotId),
      },
    ]);

    return found[0] ?? null;
  }

  /** Una existencia por lote, la que no tiene lote incluida, y sin orden garantizado. */
  static async listByArticleAndWarehouse(
    reader: StockReader,
    articleId: string,
    warehouseId: string,
  ): Promise<readonly Stock[]> {
    return reader.findByArticleAndWarehouse(new ArticleId(articleId), new WarehouseId(warehouseId));
  }
}
