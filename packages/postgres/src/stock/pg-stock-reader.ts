import type {
  ArticleId,
  LocationId,
  StockFilter,
  StockKey,
  StockPair,
  StockReader,
  WarehouseId,
} from '@pazos-dev/inventory-core';
import { Stock } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

/** Fila de `stock`: las columnas se nombran una por una, nunca `select *`. */
type StockRow = {
  article_id: string;
  warehouse_id: string;
  lot_id: string | null;
  location_id: string | null;
  quantity: number;
};

const SELECT_STOCK = 'select article_id, warehouse_id, lot_id, location_id, quantity from stock';

/** Rehidrata la existencia con el constructor del dominio: el lote y la ubicacion nulos son valores. */
function toStock(row: StockRow): Stock {
  return new Stock({
    articleId: row.article_id,
    warehouseId: row.warehouse_id,
    lotId: row.lot_id,
    locationId: row.location_id,
    quantity: row.quantity,
  });
}

/**
 * Lectura de existencias.
 *
 * La clave completa incluye lote y ubicacion, y los dos son opcionales en la tabla, asi que la
 * comparacion usa `is not distinct from`: igualdad de SQL trata `null = null` como desconocido y
 * dejaria afuera justo la existencia sin lote o sin ubicar, que es una existencia valida.
 */
export class PgStockReader implements StockReader {
  protected readonly session: PgSession;

  constructor(session: PgSession) {
    this.session = session;
  }

  async findMany(keys: readonly StockKey[]): Promise<readonly Stock[]> {
    if (keys.length === 0) {
      return [];
    }

    // Las dos primeras columnas van como predicado suelto y no solo adentro del `exists`: es lo que le
    // da al indice unico un predicado guia con el que entrar. Sin eso el planificador no puede usar
    // `is not distinct from` como condicion de indice, estima diez filas pedidas y elige un hash semi
    // join con recorrido completo de `stock` —234 ms contra 0,5 ms por una sola clave, medido sobre
    // 200 000 existencias—. Angostar por articulo y almacen no cambia el resultado: toda fila que
    // satisface el `exists` tiene esas dos columnas iguales a las de alguna clave pedida.
    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK}
        where stock.article_id = any($1::text[])
          and stock.warehouse_id = any($2::text[])
          and exists (
            select 1
            from unnest($1::text[], $2::text[], $3::text[], $4::text[])
              as asked (article_id, warehouse_id, lot_id, location_id)
            where asked.article_id = stock.article_id
              and asked.warehouse_id = stock.warehouse_id
              and asked.lot_id is not distinct from stock.lot_id
              and asked.location_id is not distinct from stock.location_id
          )`,
      [
        keys.map((key) => key.articleId.value),
        keys.map((key) => key.warehouseId.value),
        keys.map((key) => key.lotId?.value ?? null),
        keys.map((key) => key.locationId?.value ?? null),
      ],
    );

    return rows.map(toStock);
  }

  async findByPairs(pairs: readonly StockPair[]): Promise<readonly Stock[]> {
    if (pairs.length === 0) {
      return [];
    }

    // Todos los pares en un solo viaje: el lote y la ubicacion no acotan porque el par los cruza.
    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK}
        where exists (
          select 1
          from unnest($1::text[], $2::text[]) as asked (article_id, warehouse_id)
          where asked.article_id = stock.article_id
            and asked.warehouse_id = stock.warehouse_id
        )`,
      [pairs.map((pair) => pair.articleId.value), pairs.map((pair) => pair.warehouseId.value)],
    );

    return rows.map(toStock);
  }

  async findByArticle(articleId: ArticleId, filter?: StockFilter): Promise<readonly Stock[]> {
    const values: unknown[] = [articleId.value];
    let sql = `${SELECT_STOCK} where article_id = $1`;

    if (filter?.warehouseId !== undefined) {
      values.push(filter.warehouseId.value);
      sql += ` and warehouse_id = $${values.length}`;
    }

    if (filter?.locationId !== undefined) {
      values.push(filter.locationId.value);
      sql += ` and location_id = $${values.length}`;
    }

    const { rows } = await this.session.query<StockRow>(sql, values);

    return rows.map(toStock);
  }

  async findByLocation(locationId: LocationId): Promise<readonly Stock[]> {
    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK} where location_id = $1`,
      [locationId.value],
    );

    return rows.map(toStock);
  }

  async existsInWarehouse(warehouseId: WarehouseId): Promise<boolean> {
    // Una existencia en cero sigue siendo una fila del almacen: la pregunta es por la fila, no por
    // la cantidad.
    const { rows } = await this.session.query<{ present: boolean }>(
      'select exists (select 1 from stock where warehouse_id = $1) as present',
      [warehouseId.value],
    );

    return rows[0]?.present ?? false;
  }
}
