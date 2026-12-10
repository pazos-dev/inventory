import { LocationId } from '../../domain/location/index.js';
import { ArticleId } from '../../domain/shared/index.js';
import type { Quantity } from '../../domain/shared/value-objects/quantity.js';
import { StockRules } from '../../domain/stock/rules.js';
import type { Stock } from '../../domain/stock/index.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { ReservationReader } from '../reservation/index.js';
import { totalQuantity } from '../shared/quantity-total.js';
import type { Page, PageQuery } from '../shared/index.js';
import { PaginationRules } from '../shared/pagination/rules.js';
import { availableLevel, type StockLevels } from './levels.js';
import type { StockFilter, StockKey, StockPair, StockReader } from './ports.js';

/**
 * El articulo llega como texto y los filtros son opcionales.
 *
 * Con almacen la respuesta se limita a ese par, con ubicacion a lo que esa ubicacion guarda del
 * articulo y con los dos a lo que cumple las dos cosas: sin ninguno, el articulo entero.
 */
export interface StockListInput {
  readonly articleId: string;
  readonly warehouseId?: string;
  readonly locationId?: string;
}

/**
 * El cursor de la lectura por articulo, tal como llega del borde: la clave de la ultima fila leida.
 *
 * Lleva el almacen y no el `articleId`, que es el del pedido: el articulo ya se nombro y repetirlo en
 * el cursor solo abre la puerta a que los dos no coincidan.
 */
export interface StockCursorInput {
  readonly warehouseId: string;
  readonly lotId?: string | null;
  readonly locationId?: string | null;
}

/** Los ids se validan aca, antes del puerto; sin filtros no hay objeto que pasarle. */
function filterOf(input: StockListInput): StockFilter | undefined {
  const warehouseId =
    input.warehouseId === undefined ? undefined : new WarehouseId(input.warehouseId);
  const locationId = input.locationId === undefined ? undefined : new LocationId(input.locationId);

  if (warehouseId === undefined && locationId === undefined) {
    return undefined;
  }

  return {
    ...(warehouseId === undefined ? {} : { warehouseId }),
    ...(locationId === undefined ? {} : { locationId }),
  };
}

/** La clave del cursor: el articulo es el del pedido. Un cursor invalido falla antes del puerto. */
function cursorOf(articleId: ArticleId, after: StockCursorInput | null): StockKey | null {
  if (after === null) {
    return null;
  }

  return {
    articleId,
    warehouseId: new WarehouseId(after.warehouseId),
    lotId: StockRules.lotOrNull(after.lotId),
    locationId: StockRules.locationOrNull(after.locationId),
  };
}

/**
 * Recorre el articulo entero con el cursor, pagina a pagina, desde `null`.
 *
 * Es lo que `total` necesita y no cabe en una sola lectura: el puerto devuelve una pagina, asi que
 * sumar el articulo es recorrerlas. La pagina es la del flujo (`MAX_STREAM_LIMIT`) y no la de un
 * listado: ese techo existe para que una pantalla no pida la tabla entera, y aca el que pagina es una
 * suma leyendo todo lo que hay de ese articulo.
 *
 * Camina con el cursor y no con `offset` porque el que suma lee el articulo entero: con `offset` cada
 * viaje recorreria desde la primera fila del articulo para descartar lo ya sumado.
 */
async function everyStock(
  reader: StockReader,
  articleId: ArticleId,
  filter: StockFilter | undefined,
): Promise<readonly Stock[]> {
  const pageSize = PaginationRules.MAX_STREAM_LIMIT;
  const stocks: Stock[] = [];
  let cursor: StockKey | null = null;

  for (;;) {
    const page = await reader.findByArticleAfter(articleId, cursor, pageSize, filter);
    stocks.push(...page);

    if (page.length < pageSize) {
      return stocks;
    }

    const last = page[page.length - 1];

    if (last === undefined) {
      return stocks;
    }

    // El cursor es la ultima fila leida: la proxima pagina arranca donde esta termino y no recorre
    // el indice desde el principio para descartar lo ya leido.
    cursor = {
      articleId: last.articleId,
      warehouseId: last.warehouseId,
      lotId: last.lotId,
      locationId: last.locationId,
    };
  }
}

export class StockQueries {
  private constructor() {}

  /**
   * La ausencia es una respuesta; una identidad invalida falla como error de dominio.
   *
   * `lotId` ausente o `null` es la existencia sin lote y `locationId` ausente o `null` la que no
   * esta ubicada: las dos son identidades validas y distintas de las que si lo tienen.
   */
  static async get(
    reader: StockReader,
    key: {
      articleId: string;
      warehouseId: string;
      lotId?: string | null;
      locationId?: string | null;
    },
  ): Promise<Stock | null> {
    const found = await reader.findMany([
      {
        articleId: new ArticleId(key.articleId),
        warehouseId: new WarehouseId(key.warehouseId),
        lotId: StockRules.lotOrNull(key.lotId),
        locationId: StockRules.locationOrNull(key.locationId),
      },
    ]);

    return found[0] ?? null;
  }

  /**
   * Una pagina de las existencias del articulo, en el orden que declara el puerto y por `offset`.
   *
   * Con almacen se limita a ese par, con ubicacion a lo que esa ubicacion guarda del articulo y con
   * los dos a lo que cumple las dos cosas; sin ninguno, el articulo entero. La pagina y el salto se
   * validan aca, antes del puerto, y el caso de uso pide `limit + 1` para responder `hasMore` sin
   * exigirle un `COUNT` al adaptador.
   */
  static async list(
    reader: StockReader,
    input: StockListInput,
    query: PageQuery,
  ): Promise<Page<Stock>> {
    const articleId = new ArticleId(input.articleId);
    const limit = PaginationRules.limit(query.limit);
    const offset = PaginationRules.offset(query.offset);

    const found = await reader.findByArticle(
      articleId,
      { limit: limit + 1, offset },
      filterOf(input),
    );

    return { items: found.slice(0, limit), hasMore: found.length > limit };
  }

  /**
   * La misma pagina, pero desde el cursor: es la lectura que camina el articulo entero sin volver a
   * recorrer lo ya leido, y la que usa `total`.
   *
   * El cursor continua dentro de lo acotado y se valida aca, antes del puerto: un cursor que no es una
   * identidad es un pedido mal armado. Sin cursor la pagina arranca en la primera, y el caso de uso
   * pide `limit + 1` para responder `hasMore`, igual que en `list`.
   */
  static async listAfter(
    reader: StockReader,
    input: StockListInput,
    after: StockCursorInput | null,
    limit: number,
  ): Promise<Page<Stock>> {
    const articleId = new ArticleId(input.articleId);
    const pageSize = PaginationRules.limit(limit);

    const found = await reader.findByArticleAfter(
      articleId,
      cursorOf(articleId, after),
      pageSize + 1,
      filterOf(input),
    );

    return { items: found.slice(0, pageSize), hasMore: found.length > pageSize };
  }

  /**
   * Total del articulo, del par cuando se pide un almacen, o de la ubicacion que se filtra.
   *
   * Es una derivacion del listado: suma las cantidades de las existencias del articulo, caminando sus
   * paginas con el cursor y sin camino de consulta propio. Las respuestas no pueden divergir porque el
   * total sale de las mismas existencias que el listado, en el mismo orden. Sin existencias el total
   * es cero.
   */
  static async total(reader: StockReader, input: StockListInput): Promise<Quantity> {
    const stocks = await everyStock(reader, new ArticleId(input.articleId), filterOf(input));

    return totalQuantity(stocks);
  }

  /**
   * Los tres niveles de un par articulo + almacen: lo fisico, lo reservado y lo disponible.
   *
   * Es una lectura, no una transaccion: una `findByPairs` y una `findActiveFor` para el mismo
   * par. La fisica suma todas las existencias del par —todos los lotes y ubicaciones— y la reservada
   * suma todas las reservas activas del par, aunque nombren un lote o una ubicacion: la reserva es
   * del par, asi que una reserva con lote bloquea el par entero.
   *
   * La disponible se deriva de las dos —nunca se guarda— y se recorta en cero para mostrar. El par
   * sin existencias responde cero en los tres niveles.
   */
  static async levels(
    stocks: StockReader,
    reservations: ReservationReader,
    pair: { articleId: string; warehouseId: string },
  ): Promise<StockLevels> {
    const key: StockPair = {
      articleId: new ArticleId(pair.articleId),
      warehouseId: new WarehouseId(pair.warehouseId),
    };

    const physical = totalQuantity(await stocks.findByPairs([key]));
    const reserved = totalQuantity(await reservations.findActiveFor([key]));

    return { physical, reserved, available: availableLevel(physical, reserved) };
  }
}
