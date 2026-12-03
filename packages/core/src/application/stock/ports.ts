import type { ArticleId } from '../../domain/shared/index.js';
import type { Stock } from '../../domain/stock/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';

/**
 * Existencias por articulo y almacen.
 *
 * La identidad de una existencia es el par articulo + almacen, asi que la lectura se pide por ese
 * par. No hay alta explicita: un movimiento que entra a un almacen sin registro previo crea la
 * existencia, porque la existencia es la proyeccion del historial.
 *
 * Lectura y escritura van en lote: un movimiento toca varios almacenes y cada viaje de mas es una
 * ventana de concurrencia dentro de la misma transaccion.
 */
export interface StockRepository {
  /** Solo las existencias que ya estan: la que falta no existe todavia, no es un error. */
  findMany(articleId: ArticleId, warehouseIds: readonly WarehouseId[]): Promise<readonly Stock[]>;

  saveMany(stocks: readonly Stock[]): Promise<void>;
}
