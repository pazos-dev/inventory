import type { LotPolicy, Movement, MovementId } from '../../domain/movement/index.js';
import type { ArticleId, CompanyId } from '../../domain/shared/index.js';
import type { LocationDirectory } from '../location/index.js';
import type { ReservationReader, ReservationWriter } from '../reservation/index.js';
import type { PageQuery } from '../shared/index.js';
import type { StockMinimumReader, StockRepository } from '../stock/index.js';

/** Lo que el inventario necesita del catalogo, en una sola respuesta: existencia y politica de lote. */
export interface ArticleDescription {
  readonly exists: boolean;
  readonly lotPolicy: LotPolicy;
}

/**
 * Consulta al motor de catalogo: el inventario no posee el articulo, solo pregunta por el.
 *
 * Una sola llamada devuelve las dos cosas que el caso de uso necesita —si existe y si se sigue por
 * lote— para no abrir dos viajes contra otro proyecto por el mismo hecho.
 *
 * La empresa es del alcance y no del pedido, aca y en el catalogo: el articulo se pregunta por su id
 * porque `ART-1` es un codigo de cada empresa. El catalogo que se inyecta tiene que responder por la
 * misma empresa que el motor —`movementDependencies` lo comprueba al armarlos—, o un movimiento de
 * una empresa se validaria contra el articulo homonimo de otra.
 */
export interface ArticleCatalog {
  /** La empresa por la que este catalogo responde. */
  readonly company: CompanyId;

  describe(articleId: ArticleId): Promise<ArticleDescription>;
}

/** `alreadyRecorded` trae el guardado: repetir el hecho no es un error. */
export type MovementInsertion =
  | { readonly status: 'inserted' }
  | { readonly status: 'alreadyRecorded'; readonly movement: Movement };

export interface MovementReader {
  findById(id: MovementId): Promise<Movement | null>;

  /**
   * Una pagina del historial **en el orden en que los hechos se registraron**, del primero al ultimo.
   *
   * El orden de reproduccion es el de registro, no el de `occurredAt`: la fecha es tiempo del negocio
   * y dos hechos pueden compartirla, asi que ordenar por fecha puede aplicar una salida antes que la
   * entrada que la hizo posible y declarar corrupto un inventario valido. `occurredAt` sigue siendo
   * dato del hecho, no su lugar en la historia.
   *
   * Ese orden es parte del contrato porque reconstruir la existencia es aplicar los efectos en ese
   * orden: dos paginas consecutivas componen la misma secuencia que una sola, y la misma consulta
   * repetida devuelve la misma secuencia. Hasta `limit` movimientos: el caso de uso pide `limit + 1`
   * y recorta.
   */
  list(query: PageQuery): Promise<readonly Movement[]>;

  /**
   * La pagina siguiente del historial **despues de ese movimiento**, en el mismo orden de registro que
   * promete `list`: `null` arranca en el mas viejo.
   *
   * Existe al lado de `list` porque no son la misma lectura. `list` pagina por `offset` para una
   * pantalla —quien pide la pagina 3 no quiere la 1 ni la 2—, y cada viaje recorre el indice desde el
   * principio para descartar lo salteado, asi que recorrer el historial entero con `list` cuesta mas
   * por pagina cuanto mas avanza. Esta pagina por keyset sobre la secuencia de registro: el cursor es
   * el ultimo movimiento que se aplico y cada pagina es un rango del indice, igual de barato al
   * principio que al final. Es la que usa la reconstruccion, que necesita la historia completa y no
   * una pantalla.
   *
   * Hasta `limit` movimientos. Con un historial que no cambia, paginas consecutivas a partir de
   * `null` componen la misma secuencia que `list`, sin repetir ni saltear: quien la recorre pasa el
   * ultimo id que recibio como cursor de la proxima. Una pagina vacia es el final de la historia.
   *
   * Un cursor que no existe no puede responder una pagina vacia: eso cortaria el historial en
   * silencio y quien lee creeria haber llegado al final. El adaptador falla.
   */
  listAfter(after: MovementId | null, limit: number): Promise<readonly Movement[]>;

  /**
   * Todos los movimientos que llevan esa referencia, en cualquier motivo y sin orden garantizado.
   *
   * La referencia llega ya recortada y no vacia: el caso de uso la construye antes del puerto, y una
   * referencia en blanco no es una que pueda existir.
   */
  findByReference(reference: string): Promise<readonly Movement[]>;

  /**
   * Hasta `limit` movimientos del articulo, saltando `offset`.
   *
   * El orden es estable entre llamadas —dos paginas consecutivas componen la misma secuencia que una
   * sola— para que el `offset` signifique lo mismo en cada viaje; el caso de uso pide `limit + 1` y
   * recorta.
   */
  findByArticle(articleId: ArticleId, query: PageQuery): Promise<readonly Movement[]>;
}

/** La repeticion la resuelve el adaptador con un indice unico, no una lectura previa. */
export interface MovementWriter {
  insert(movement: Movement): Promise<MovementInsertion>;
}

/** Lo que la unidad de trabajo tiene que garantizar ademas de atomicidad. */
export interface UnitOfWorkRequest {
  /** La unidad de trabajo necesita ver un solo instante del historial, no una lectura que cambie. */
  readonly isolation?: 'snapshot';
  /**
   * La unidad de trabajo reescribe una proyeccion entera del historial y no puede cruzarse con una
   * escritura concurrente. Un adaptador que sabe tomarlo bloquea los recursos antes de la primera
   * lectura; uno que no puede rechaza el pedido en vez de cumplirlo a medias.
   */
  readonly exclusive?: boolean;
}

/** Limite de una transaccion, para que un movimiento y las existencias que toca se escriban juntos. */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>, request?: UnitOfWorkRequest): Promise<T>;
}

export interface MovementDependencies {
  readonly movements: MovementWriter;
  readonly stocks: StockRepository;
  readonly articles: ArticleCatalog;
  readonly minimums: StockMinimumReader;
  /**
   * Las reservas activas de los pares del movimiento, en una sola lectura: la de la referencia es la
   * que el hecho consume y las demas son lo que una salida no puede tocar —la disponible es fisico
   * menos reservado—. El minimo tambien se mide contra esa disponible y no contra el total fisico,
   * porque un almacen lleno de existencia comprometida igual se repone.
   */
  readonly reservations: ReservationReader;
  /**
   * Consumir la reserva que el hecho salda: la salida y el cambio de estado son un solo hecho, asi
   * que van en la misma unidad de trabajo y el registro necesita escribir, no solo leer.
   */
  readonly reservationWriter: ReservationWriter;
  /**
   * Si la ubicacion de un efecto pertenece a su almacen: el registro pregunta antes de la
   * transaccion, porque la tabla de ubicaciones es de otro modulo.
   */
  readonly locations: LocationDirectory;
  readonly unitOfWork: UnitOfWork;
}
