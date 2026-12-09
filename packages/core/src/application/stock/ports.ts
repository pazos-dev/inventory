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
 * Filtros de la lectura por articulo.
 *
 * Los dos son opcionales y acotan: con almacen la respuesta se limita a ese par, con ubicacion a lo
 * que esa ubicacion guarda del articulo, y con los dos a lo que cumple las dos cosas. Sin ninguno
 * la respuesta es el articulo entero.
 */
export interface StockFilter {
  readonly warehouseId?: WarehouseId;
  readonly locationId?: LocationId;
}

/**
 * Par articulo + almacen, sin lote: la clave del minimo y la de la lectura por pares.
 *
 * El lote no forma parte del par porque el minimo se mide contra el total del almacen, asi que la
 * lectura por pares tambien cruza los lotes.
 */
export interface StockPair {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
}

/**
 * Lectura de existencias, sin ninguna forma de escribir.
 *
 * `findMany` pide la identidad completa porque el movimiento ya sabe que lote toca, lote incluido.
 * `findByPairs` pide varios pares articulo + almacen en un solo viaje, `findByArticle` es la lectura
 * por articulo, con filtros opcionales, y `findByLocation` la lectura por ubicacion, que es la que
 * decide si una ubicacion todavia guarda existencias.
 */
export interface StockReader {
  /** Solo las existencias que ya estan: la que falta no existe todavia, no es un error. */
  findMany(keys: readonly StockKey[]): Promise<readonly Stock[]>;

  /**
   * Varios pares articulo + almacen en **una sola** lectura, para que un movimiento no pregunte una
   * vez por cada par que toca; sin pares la respuesta es nada.
   *
   * Devuelve todas las existencias de esos pares, de cualquier lote y ubicacion, sin orden
   * garantizado: sumar por par es cosa de quien pregunta.
   */
  findByPairs(pairs: readonly StockPair[]): Promise<readonly Stock[]>;

  /**
   * Una existencia por lote y ubicacion, sin orden garantizado; el articulo o el filtro que no
   * tiene existencias responde `[]`.
   *
   * Sin filtros no hay nada que acotar: la respuesta cruza todos los almacenes y ubicaciones del
   * articulo. No hay promesa de orden ni de pagina: el adaptador devuelve lo que tiene.
   */
  findByArticle(articleId: ArticleId, filter?: StockFilter): Promise<readonly Stock[]>;

  /**
   * Todas las existencias de una ubicacion, de cualquier articulo y lote, sin orden garantizado.
   *
   * La ubicacion que no guarda nada responde `[]`. Se lee por ubicacion y no por articulo porque
   * quien pregunta —el borrado de la ubicacion— no sabe que articulos la ocupan.
   */
  findByLocation(locationId: LocationId): Promise<readonly Stock[]>;

  /**
   * Si el almacen guarda alguna existencia, sea cual sea el articulo, el lote o la ubicacion.
   *
   * Es la pregunta del borrado del almacen: quien borra no sabe que articulos lo ocupan, asi que
   * pregunta por el almacen entero y no por articulo ni por ubicacion.
   */
  existsInWarehouse(warehouseId: WarehouseId): Promise<boolean>;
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
   * Bloquea esos pares hasta el final de la transaccion, exista o no la existencia que hoy los ocupa.
   *
   * Es lo que evita el lost update: entre la lectura por pares y la escritura absoluta que sale de
   * ella no puede entrar otro registro del mismo par, y una identidad que todavia no existe —otro
   * lote, otra ubicacion— queda adentro igual, porque el bloqueo es del par y no de la fila. Se pide
   * adentro de una transaccion: uno que muere con el statement no frena a nadie.
   *
   * Un adaptador que no puede bloquear rechaza el pedido en vez de cumplirlo a medias.
   */
  lockByPairs(pairs: readonly StockPair[]): Promise<void>;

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
 * articulo con tres lotes en un almacen tiene un solo minimo. Es el mismo par que lee `findByPairs`,
 * con nombre propio porque es el de otro puerto.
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
