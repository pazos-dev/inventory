import { LocationId } from '../../domain/location/index.js';
import { ArticleId } from '../../domain/shared/index.js';
import { Quantity } from '../../domain/shared/value-objects/quantity.js';
import { StockRules } from '../../domain/stock/rules.js';
import type { Stock } from '../../domain/stock/index.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { ReservationReader } from '../reservation/index.js';
import { availableLevel, type StockLevels } from './levels.js';
import type { StockFilter, StockPair, StockReader } from './ports.js';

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

/** Suma de cantidades: el total del listado y los dos niveles de un par se cuentan igual. */
function sumOf(entries: readonly { readonly quantity: Quantity }[]): Quantity {
  return entries.reduce((total, entry) => total.add(entry.quantity), new Quantity(0));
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
   * Una existencia por lote y ubicacion, la que no tiene lote y la que no esta ubicada incluidas, y
   * sin orden garantizado.
   *
   * Con almacen se limita a ese par, con ubicacion a lo que esa ubicacion guarda del articulo y con
   * los dos a lo que cumple las dos cosas; sin ninguno devuelve el articulo entero.
   */
  static async list(reader: StockReader, input: StockListInput): Promise<readonly Stock[]> {
    return reader.findByArticle(new ArticleId(input.articleId), filterOf(input));
  }

  /**
   * Total del articulo, del par cuando se pide un almacen, o de la ubicacion que se filtra.
   *
   * Es una derivacion de `list`: suma las cantidades de las existencias que esa lectura devuelve,
   * asi que pide el lector una sola vez y no tiene un camino de consulta propio. Las dos respuestas
   * no pueden divergir porque el total sale de las mismas existencias que el listado. Sin existencias
   * el total es cero.
   */
  static async total(reader: StockReader, input: StockListInput): Promise<Quantity> {
    const stocks = await StockQueries.list(reader, input);

    return sumOf(stocks);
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

    const physical = sumOf(await stocks.findByPairs([key]));
    const reserved = sumOf(await reservations.findActiveFor([key]));

    return { physical, reserved, available: availableLevel(physical, reserved) };
  }
}
