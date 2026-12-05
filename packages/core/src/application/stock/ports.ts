import type { ArticleId } from '../../domain/shared/index.js';
import type { LotId, Stock } from '../../domain/stock/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';

/**
 * Clave de una existencia: articulo, almacen y lote.
 *
 * La identidad de una existencia incluye el lote, asi que la lectura se pide por la identidad
 * completa y no por el almacen suelto. `lotId: null` es la existencia sin lote, una clave valida y
 * distinta de las que si tienen lote.
 */
export interface StockKey {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
}

/**
 * Existencias por articulo, almacen y lote.
 *
 * No hay alta explicita: un movimiento que entra a una identidad sin registro previo crea la
 * existencia, porque la existencia es la proyeccion del historial.
 *
 * Lectura y escritura van en lote: un movimiento toca varias existencias y cada viaje de mas es
 * una ventana de concurrencia dentro de la misma transaccion.
 */
export interface StockRepository {
  /** Solo las existencias que ya estan: la que falta no existe todavia, no es un error. */
  findMany(keys: readonly StockKey[]): Promise<readonly Stock[]>;

  saveMany(stocks: readonly Stock[]): Promise<void>;
}
