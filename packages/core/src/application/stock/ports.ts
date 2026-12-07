import type { LocationId } from '../../domain/location/index.js';
import type { ArticleId } from '../../domain/shared/index.js';
import type { LotId, Stock, StockMinimum } from '../../domain/stock/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';

/**
 * Clave de una existencia: articulo, almacen, lote y ubicacion.
 *
 * La identidad de una existencia incluye el lote y la ubicacion, asi que la lectura se pide por la
 * identidad completa y no por el almacen suelto. `lotId: null` es la existencia sin lote y
 * `locationId: null` la que no esta ubicada: dos claves validas y distintas de las que si lo
 * tienen.
 */
export interface StockKey {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
  readonly locationId: LocationId | null;
}

/**
 * Lectura de existencias, sin ninguna forma de escribir.
 *
 * `findMany` pide la identidad completa porque el movimiento ya sabe que lote toca, lote incluido.
 * `findByArticle` es la lectura por articulo: sin almacen devuelve todo lo que el articulo tiene en
 * todos los almacenes, y con almacen se limita a ese par.
 */
export interface StockReader {
  /** Solo las existencias que ya estan: la que falta no existe todavia, no es un error. */
  findMany(keys: readonly StockKey[]): Promise<readonly Stock[]>;

  /**
   * Una existencia por lote y ubicacion, sin orden garantizado; el articulo o el par que no tiene
   * existencias responde `[]`.
   *
   * Sin `warehouseId` no hay par que fijar: la respuesta cruza todos los almacenes del articulo.
   * No hay promesa de orden ni de pagina: el adaptador devuelve lo que tiene.
   */
  findByArticle(articleId: ArticleId, warehouseId?: WarehouseId): Promise<readonly Stock[]>;
}

/**
 * Existencias por articulo, almacen, lote y ubicacion.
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

/**
 * Clave de un minimo: articulo + almacen, sin lote.
 *
 * El minimo se mide contra el total del par, asi que el lote no forma parte de su identidad: un
 * articulo con tres lotes en un almacen tiene un solo minimo.
 */
export interface StockMinimumKey {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
}

/**
 * Lectura de minimos: solo los que existen.
 *
 * `findMany` es en lote porque un movimiento toca varios pares y el registro no puede pagar un
 * viaje por cada uno. El par sin minimo no es un error: simplemente no aparece en la respuesta.
 */
export interface StockMinimumReader {
  findMany(keys: readonly StockMinimumKey[]): Promise<readonly StockMinimum[]>;
}

/**
 * Escritura de minimos por la clave del par.
 *
 * `save` es un upsert, no un alta: la identidad es articulo + almacen y no hay un id que elegir.
 */
export interface StockMinimumWriter {
  save(minimum: StockMinimum): Promise<void>;
  remove(key: StockMinimumKey): Promise<void>;
}
