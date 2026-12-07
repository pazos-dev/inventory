import { ArticleId } from '../../domain/shared/index.js';
import { Quantity } from '../../domain/shared/value-objects/quantity.js';
import { StockRules } from '../../domain/stock/rules.js';
import type { Stock } from '../../domain/stock/index.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { StockReader } from './ports.js';

/** El articulo llega como texto y el almacen es opcional: sin el, la consulta cruza todos. */
export interface StockListInput {
  readonly articleId: string;
  readonly warehouseId?: string;
}

function warehouseOf(input: StockListInput): WarehouseId | undefined {
  return input.warehouseId === undefined ? undefined : new WarehouseId(input.warehouseId);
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
   * Con almacen se limita a ese par; sin almacen devuelve todo lo que el articulo tiene en todos.
   */
  static async list(reader: StockReader, input: StockListInput): Promise<readonly Stock[]> {
    return reader.findByArticle(new ArticleId(input.articleId), warehouseOf(input));
  }

  /**
   * Total del articulo, o del par cuando se pide un almacen.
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
