import type { ArticleId } from '../../domain/shared/index.js';
import type { Stock } from '../../domain/stock/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';

/**
 * Existencias por articulo y almacen.
 *
 * La identidad de una existencia es el par articulo + almacen, asi que la lectura se pide por ese
 * par. No hay alta explicita: un movimiento que entra a un almacen sin registro previo crea la
 * existencia, porque la existencia es la proyeccion del historial.
 */
export interface StockRepository {
  find(articleId: ArticleId, warehouseId: WarehouseId): Promise<Stock | null>;
  save(stock: Stock): Promise<void>;
}
