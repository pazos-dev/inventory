import type { LocationId } from '../../domain/location/index.js';
import type { ArticleId } from '../../domain/shared/index.js';
import type { LotId, Stock, StockMinimum } from '../../domain/stock/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';
import type { PageQuery } from '../shared/index.js';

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
 *
 * Acotan el recorrido, no lo reinician: el cursor continua dentro de lo acotado, asi que el orden
 * sigue siendo el mismo y la pagina siguiente es lo que falta de esa misma secuencia.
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
 * `findByPairs` pide varios pares articulo + almacen en un solo viaje, `findByArticle` y
 * `findByArticleAfter` son las dos lecturas por articulo —por `offset` y por cursor, con el mismo
 * orden y los mismos filtros opcionales— y `findByLocation` la lectura por ubicacion, que es la que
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
   * Una pagina de las existencias del articulo **en el orden que declara este contrato**, por
   * `limit`/`offset`: la pantalla que pregunta por la pagina que le toca no lleva cursor. El filtro
   * que no tiene existencias responde `[]`.
   *
   * El orden es parte del contrato y no un detalle del adaptador: es el mismo que declara
   * `findByArticleAfter` —**`warehouseId`, despues `lotId` con los nulos primero, despues
   * `locationId` con los nulos primero**— y es lo que hace que las dos lecturas den el mismo
   * recorrido. Concatenar estas paginas y caminar con el cursor son la misma secuencia, y el contrato
   * lo exige con un caso; sin ese orden serian dos listas distintas y quien recorre leeria la que
   * eligio. El orden es total dentro del articulo porque la clave de una existencia es el articulo, el
   * almacen, el lote y la ubicacion.
   *
   * `filter` acota igual que en la lectura por cursor: con almacen la respuesta se limita a ese par,
   * con ubicacion a lo que esa ubicacion guarda del articulo, y sin ninguno es el articulo entero.
   *
   * Hasta `limit` existencias: el caso de uso pide `limit + 1` y recorta para responder `hasMore`. Un
   * `offset` mas alla del final es una pagina vacia, que es el final de la lectura.
   */
  findByArticle(
    articleId: ArticleId,
    query: PageQuery,
    filter?: StockFilter,
  ): Promise<readonly Stock[]>;

  /**
   * Una pagina de las existencias del articulo **en el orden que declara este contrato**, despues de
   * ese cursor: `null` arranca en la primera. El filtro que no tiene existencias responde `[]`.
   *
   * El cursor es la clave de la ultima fila devuelta y la pagina siguiente es el tramo que va
   * despues, asi que sin ese orden dos paginas consecutivas no componen la misma secuencia que una
   * sola y quien recorre repite o saltea filas.
   *
   * El orden es **`warehouseId`, despues `lotId` con los nulos primero, despues `locationId` con los
   * nulos primero**, y es total: dentro del articulo, dos existencias distintas no comparten esa
   * terna, porque la clave de una existencia es el articulo, el almacen, el lote y la ubicacion. Una
   * pagina vacia es el final de la lectura.
   *
   * `lotId: null` y `locationId: null` son valores del orden, no ausencias: la existencia sin lote va
   * antes que todas las que lo tienen, y lo mismo la que no esta ubicada. Un cursor con lote nulo
   * quiere decir «ya se leyeron las sin lote de ese almacen», no «el menor de los textos»: compararlo
   * como si el nulo fuera un texto vacio puede dejar filas afuera, asi que el sentinelo que use el
   * adaptador no puede coincidir con una identidad legal —un id en blanco no lo es— ni cambiar el
   * lugar de la fila en el orden. El mecanismo es del adaptador; el orden y la exactitud son del
   * puerto.
   *
   * El cursor es la `StockKey` de la ultima fila devuelta. Lleva el articulo porque la clave lo lleva,
   * pero quien pide ya lo nombro en el primer argumento: el cursor de otro articulo no esta en esta
   * secuencia y el adaptador falla en vez de continuar.
   *
   * Por eso esta lectura pagina por keyset: con el cursor la pagina es un rango del indice y cuesta
   * lo mismo al principio que al final, mientras que con `offset` cada viaje recorre lo ya leido para
   * descartarlo. Las dos lecturas existen porque no prometen lo mismo —con `offset` una fila insertada
   * antes del punto repetiria o saltearia una fila, con cursor no—, y comparten el orden para que el
   * recorrido sea el mismo.
   *
   * `filter` acota y el cursor continua dentro de lo acotado: los dos combinados son la secuencia de
   * esa lectura, asi que el recorrido de un almacen o de una ubicacion se hace con el mismo cursor y
   * el mismo orden que el del articulo entero.
   *
   * Hasta `limit` existencias: el caso de uso pide `limit + 1` y recorta para responder `hasMore`.
   *
   * Un cursor que no existe no puede responder una pagina vacia: eso cortaria la lectura en silencio
   * y quien la recorre creeria haber llegado al final. El adaptador falla.
   */
  findByArticleAfter(
    articleId: ArticleId,
    after: StockKey | null,
    limit: number,
    filter?: StockFilter,
  ): Promise<readonly Stock[]>;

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
  /**
   * Escribe existencias, y cada escritura tiene que continuar la que esta guardada.
   *
   * La version que trae la existencia es la que la fila va a tener: `saveMany` acepta una existencia
   * con version `V` solo si el valor previo de su clave —la fila guardada, o la ausencia, que cuenta
   * como `0`— es exactamente `V - 1`. Cualquier otra cosa es una escritura vieja y rechaza **el lote
   * entero**, nunca una parte, con `StockVersionConflictError`, que lleva la clave y las dos
   * versiones: escribir la mitad dejaria un movimiento aplicado a medias y un saldo que no dice que
   * lo esta.
   *
   * Un lote puede traer la misma identidad varias veces y entonces se escribe **en el orden en que
   * llega**: cada aparicion lleva la version que deja la anterior, asi que dos apariciones con la
   * misma version son un conflicto y una con la version vieja rechaza el lote entero, igual que
   * cualquier otra escritura que no continua. El adaptador no puede quedarse con la ultima.
   *
   * La comparacion y la escritura son un solo paso del adaptador. `lockByPairs` cierra la ventana del
   * par y la version la de la identidad, que es la ventana de quien escribe sin pedir ese bloqueo.
   * Esa misma comparacion es la que cierra la escritura que salio de una lectura anterior a una
   * reconstruccion: `replaceAll` es una epoca y deja la fila al menos uno por encima de la que estaba
   * guardada, asi que la escritura de ese lector —que lleva `guardada + 1`— no continua la fila y se
   * rechaza.
   */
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
   * `saveMany` escribe lo que recibe y deja el resto como estaba, comparando la version de cada
   * existencia; `replaceAll` es la unica forma de hacer que el guardado y el historial digan lo
   * mismo, asi que la reconstruccion la necesita. No compara continuidad: la version que escribe cada
   * existencia es la que la reconstruccion calculo, salvo que la guardada ya este mas adelante, y en
   * ese caso escribe `guardada + 1`.
   *
   * Esa es la epoca. La reconstruccion recalcula la version contando el historial, asi que su numero
   * puede coincidir con el que un lector leyo antes de la reescritura y tiene en la mano, y sin la
   * epoca su cantidad vieja continuaria la fila reconstruida. Leer las versiones guardadas y dejarlas
   * uno mas adelante es lo que deja a esa escritura sin un numero que la continue: `saveMany` la
   * rechaza con `StockVersionConflictError` en vez de pisar lo reconstruido. La lectura va adentro de
   * la misma transaccion y de la ventana exclusiva que la reescritura ya pide, antes del borrado.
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

/**
 * Identidad de un lote dentro de un almacen: la clave con la que se pregunta su orden de ingreso.
 *
 * El lote es parte de la identidad —es lo que se ordena— y la ubicacion no: el ingreso es del lote
 * al almacen, y en que estante quedo es otra pregunta. `lotId: null` es la existencia sin lote, una
 * identidad valida: tambien tiene su primer ingreso.
 */
export interface LotArrivalKey {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
}

/**
 * Orden de ingreso de los lotes en el almacen: lo que hace falta para repartir por FIFO.
 *
 * La unica nocion de orden que el inventario tiene es el historial, y no `occurredAt`: la fecha del
 * negocio puede llegar desordenada, mientras que el orden en que los hechos se aceptaron es el que
 * existio. `firstEntryOrder` responde el numero de secuencia del **primer ingreso** de cada
 * identidad en ese almacen, asi el lote mas viejo es el de menor numero.
 *
 * La clave del mapa es `lotIdentity(articleId, warehouseId, lotId)`, hermana de las que correlacionan
 * una existencia: la arma un ayudante del motor, no cada adaptador, asi no hay dos formas de nombrar
 * el mismo lote. La identidad sin historial no aparece en la respuesta —no hay numero que responder— y
 * quien ordena la deja despues de todas las que si aparecen, porque no puede probar que sea mas
 * vieja, con el id del lote como desempate.
 *
 * Es una lectura por si sola y no se guarda en la existencia: el orden es una derivacion del
 * historial y guardarlo seria estado redundante que cada rama de escritura tendria que mantener.
 * FEFO no se pregunta aca: necesita el vencimiento del lote, que es del catalogo.
 */
export interface LotArrivalReader {
  /**
   * El primer ingreso de cada identidad, en una sola lectura y sin orden garantizado: sin claves la
   * respuesta es un mapa vacio y las identidades que el historial no tiene no ocupan lugar.
   */
  firstEntryOrder(keys: readonly LotArrivalKey[]): Promise<ReadonlyMap<string, number>>;
}
