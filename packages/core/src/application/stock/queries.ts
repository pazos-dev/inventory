import { LocationId } from '../../domain/location/index.js';
import { ArticleId } from '../../domain/shared/index.js';
import { Quantity } from '../../domain/shared/value-objects/quantity.js';
import { StockRules } from '../../domain/stock/rules.js';
import type { Stock } from '../../domain/stock/index.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { StockFilter, StockReader } from './ports.js';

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

    return stocks.reduce((total, stock) => total.add(stock.quantity), new Quantity(0));
  }
}
