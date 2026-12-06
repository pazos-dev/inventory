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
 * Lectura de existencias, sin ninguna forma de escribir.
 *
 * `findMany` pide la identidad completa porque el movimiento ya sabe que lote toca, lote incluido.
 * `findByArticleAndWarehouse` es la lectura por par: devuelve todas las existencias de ese articulo en ese
 * almacen, cualquiera sea su lote y tambien la que no tiene lote.
 */
export interface StockReader {
  /** Solo las existencias que ya estan: la que falta no existe todavia, no es un error. */
  findMany(keys: readonly StockKey[]): Promise<readonly Stock[]>;

  /**
   * Una existencia por lote, sin orden garantizado; el par que no tiene existencias responde `[]`.
   *
   * No hay promesa de orden ni de pagina: el adaptador devuelve lo que tiene.
   */
  findByArticleAndWarehouse(articleId: ArticleId, warehouseId: WarehouseId): Promise<readonly Stock[]>;
}

/**
 * Existencias por articulo, almacen y lote.
 *
 * No hay alta explicita: un movimiento que entra a una identidad sin registro previo crea la
 * existencia, porque la existencia es la proyeccion del historial.
 *
 * Escritura en lote: un movimiento toca varias existencias y cada viaje de mas es una ventana de
 * concurrencia dentro de la misma transaccion. La lectura viene de `StockReader`, asi que quien
 * solo consulta recibe el lector y no puede escribir.
 */
export interface StockRepository extends StockReader {
  saveMany(stocks: readonly Stock[]): Promise<void>;

  /**
   * La existencia guardada queda exactamente como este lote: lo que no esta, no existe.
   *
   * `saveMany` escribe lo que recibe y deja el resto como estaba; `replaceAll` es la unica forma de
   * hacer que el guardado y el historial digan lo mismo, asi que la reconstruccion la necesita.
   */
  replaceAll(stocks: readonly Stock[]): Promise<void>;
}
