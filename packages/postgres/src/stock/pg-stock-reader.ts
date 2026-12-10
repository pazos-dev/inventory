import type {
  ArticleId,
  LocationId,
  PageQuery,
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
  version: number;
};

const SELECT_STOCK =
  'select article_id, warehouse_id, lot_id, location_id, quantity, version from stock';

/**
 * La terna que ordena la lectura y que el cursor continua: almacen, lote y ubicacion, con los nulos
 * primero. La usan el `order by` y la comparacion de filas del cursor, asi que las dos dicen lo mismo.
 *
 * `coalesce(..., '')` y no una comparacion de filas sobre las columnas: la comparacion de filas
 * devuelve desconocido en cuanto una columna es nula, asi que `(warehouse_id, lot_id, location_id) >
 * (…, null, …)` dejaria afuera justo la existencia sin lote o sin ubicar. El sentinelo no puede
 * coincidir con una identidad legal —`LotId` y `LocationId` recortan y rechazan el texto vacio— y,
 * siendo el texto vacio el prefijo de todo texto no vacio, ordena antes que cualquier id: el nulo
 * queda primero sin mover ninguna fila de lugar.
 */
const STOCK_ORDER = "warehouse_id, coalesce(lot_id, ''), coalesce(location_id, '')";

/**
 * Un cursor que no existe no puede responder una pagina vacia: el que recorre las existencias del
 * articulo leeria ese vacio como el final y se quedaria con media lista, sin ninguna senal de que le
 * falta el resto. Fallar es la unica respuesta que no pierde filas, y el nombre deja reconocerla.
 */
export class UnknownStockCursorError extends Error {
  readonly cursor: StockKey;

  constructor(cursor: StockKey) {
    super(
      `there is no stock for article ${cursor.articleId.value}, ` +
        `warehouse ${cursor.warehouseId.value}, lot ${cursor.lotId?.value ?? 'none'} ` +
        `and location ${cursor.locationId?.value ?? 'none'}: ` +
        'the reading cannot continue from it',
    );

    this.name = 'UnknownStockCursorError';
    this.cursor = cursor;
  }
}

/** Rehidrata la existencia con el constructor del dominio: el lote y la ubicacion nulos son valores. */
function toStock(row: StockRow): Stock {
  return new Stock({
    articleId: row.article_id,
    warehouseId: row.warehouse_id,
    lotId: row.lot_id,
    locationId: row.location_id,
    quantity: row.quantity,
    version: row.version,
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

    const company = this.session.requireCompany();

    // Las dos primeras columnas van como predicado suelto y no solo adentro del `exists`: es lo que le
    // da al indice unico un predicado guia con el que entrar. Sin eso el planificador no puede usar
    // `is not distinct from` como condicion de indice, estima diez filas pedidas y elige un hash semi
    // join con recorrido completo de `stock` —234 ms contra 0,5 ms por una sola clave, medido sobre
    // 200 000 existencias—. Angostar por articulo y almacen no cambia el resultado: toda fila que
    // satisface el `exists` tiene esas dos columnas iguales a las de alguna clave pedida.
    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK}
        where stock.company_id = $1
          and stock.article_id = any($2::text[])
          and stock.warehouse_id = any($3::text[])
          and exists (
            select 1
            from unnest($2::text[], $3::text[], $4::text[], $5::text[])
              as asked (article_id, warehouse_id, lot_id, location_id)
            where asked.article_id = stock.article_id
              and asked.warehouse_id = stock.warehouse_id
              and asked.lot_id is not distinct from stock.lot_id
              and asked.location_id is not distinct from stock.location_id
          )`,
      [
        company.value,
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

    const company = this.session.requireCompany();

    // Todos los pares en un solo viaje: el lote y la ubicacion no acotan porque el par los cruza.
    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK}
        where stock.company_id = $1
          and exists (
            select 1
            from unnest($2::text[], $3::text[]) as asked (article_id, warehouse_id)
            where asked.article_id = stock.article_id
              and asked.warehouse_id = stock.warehouse_id
          )`,
      [
        company.value,
        pairs.map((pair) => pair.articleId.value),
        pairs.map((pair) => pair.warehouseId.value),
      ],
    );

    return rows.map(toStock);
  }

  /**
   * La pagina que pide el que lista: `limit` filas en el orden del contrato, saltando `offset`.
   *
   * Lleva el mismo `order by` que la lectura por cursor por la misma razon que lleva el suyo: es lo
   * que hace que las dos den el mismo recorrido. La que se sirve del indice como rango es la de cursor;
   * aca el `offset` recorre las filas salteadas antes de devolver la pagina.
   */
  async findByArticle(
    articleId: ArticleId,
    query: PageQuery,
    filter?: StockFilter,
  ): Promise<readonly Stock[]> {
    const scope = this.#articleScope(articleId, filter);
    const at = scope.values.length;

    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK} where ${scope.where} order by ${STOCK_ORDER} ` +
        `limit $${at + 1} offset $${at + 2}`,
      [...scope.values, query.limit, query.offset],
    );

    return rows.map(toStock);
  }

  /**
   * Una sola pasada de rango sobre `stock_article_keyset`: el cursor arranca el tramo y la pagina no
   * recorre las filas ya devueltas.
   */
  async findByArticleAfter(
    articleId: ArticleId,
    after: StockKey | null,
    limit: number,
    filter?: StockFilter,
  ): Promise<readonly Stock[]> {
    const scope = this.#articleScope(articleId, filter);

    if (after === null) {
      const { rows } = await this.session.query<StockRow>(
        `${SELECT_STOCK} where ${scope.where} order by ${STOCK_ORDER} ` +
          `limit $${scope.values.length + 1}`,
        [...scope.values, limit],
      );

      return rows.map(toStock);
    }

    // El cursor es una clave de este articulo. El rango de abajo compara almacen, lote y ubicacion,
    // asi que la clave de otro articulo —un valor legal en esta tabla— pasaria como posicion y la
    // pagina arrancaria en el medio del articulo pedido. Se descarta antes de consultar.
    if (!after.articleId.equals(articleId)) {
      throw new UnknownStockCursorError(after);
    }

    // La existencia se comprueba siempre, no solo cuando la pagina vuelve vacia: la comparacion por
    // valor de fila no distingue un cursor que no existe de uno que ordena antes de las filas que
    // quedan, y en ese caso la consulta devuelve filas y el cursor invalido pasaria como posicion.
    await this.#requireCursor(articleId, after, filter);

    // La comparacion de filas es lo que hace la pagina un rango: los tres terminos son las ultimas
    // tres columnas del indice, en el mismo orden. Primero el tramo que va despues del cursor.
    const at = scope.values.length;
    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK} where ${scope.where} ` +
        `and (${STOCK_ORDER}) > ($${at + 1}, $${at + 2}, $${at + 3}) ` +
        `order by ${STOCK_ORDER} limit $${at + 4}`,
      [
        ...scope.values,
        after.warehouseId.value,
        after.lotId?.value ?? '',
        after.locationId?.value ?? '',
        limit,
      ],
    );

    return rows.map(toStock);
  }

  /** Las condiciones que acotan la lectura: empresa, articulo y los filtros, numeradas desde uno. */
  #articleScope(
    articleId: ArticleId,
    filter: StockFilter | undefined,
  ): { where: string; values: readonly unknown[] } {
    const company = this.session.requireCompany();
    const values: unknown[] = [company.value, articleId.value];
    let where = 'company_id = $1 and article_id = $2';

    if (filter?.warehouseId !== undefined) {
      values.push(filter.warehouseId.value);
      where += ` and warehouse_id = $${values.length}`;
    }

    if (filter?.locationId !== undefined) {
      values.push(filter.locationId.value);
      where += ` and location_id = $${values.length}`;
    }

    return { where, values };
  }

  /**
   * La comprobacion usa el mismo alcance que la pagina —empresa, articulo y filtros—, asi que un
   * cursor que el filtro deja afuera tampoco esta en esta secuencia y falla igual.
   */
  async #requireCursor(
    articleId: ArticleId,
    after: StockKey,
    filter: StockFilter | undefined,
  ): Promise<void> {
    const { where, values } = this.#articleScope(articleId, filter);
    const at = values.length;

    const { rowCount } = await this.session.query(
      `select 1 from stock where ${where} and warehouse_id = $${at + 1} ` +
        `and lot_id is not distinct from $${at + 2} ` +
        `and location_id is not distinct from $${at + 3}`,
      [
        ...values,
        after.warehouseId.value,
        after.lotId?.value ?? null,
        after.locationId?.value ?? null,
      ],
    );

    if (rowCount === 0) {
      throw new UnknownStockCursorError(after);
    }
  }

  async findByLocation(locationId: LocationId): Promise<readonly Stock[]> {
    const company = this.session.requireCompany();

    const { rows } = await this.session.query<StockRow>(
      `${SELECT_STOCK} where company_id = $1 and location_id = $2`,
      [company.value, locationId.value],
    );

    return rows.map(toStock);
  }

  async existsInWarehouse(warehouseId: WarehouseId): Promise<boolean> {
    const company = this.session.requireCompany();

    // Una existencia en cero sigue siendo una fila del almacen: la pregunta es por la fila, no por
    // la cantidad.
    const { rows } = await this.session.query<{ present: boolean }>(
      'select exists (select 1 from stock where company_id = $1 and warehouse_id = $2) as present',
      [company.value, warehouseId.value],
    );

    return rows[0]?.present ?? false;
  }
}
