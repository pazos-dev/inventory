import type { StockMinimumKey, StockMinimumReader } from '@pazos-dev/inventory-core';
import { StockMinimum } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

/** Fila de `stock_minimum`: la clave es el par y `minimum` nulo es «sin minimo». */
type StockMinimumRow = {
  article_id: string;
  warehouse_id: string;
  minimum: number | null;
};

/** Lectura de minimos por el par articulo + almacen, sin lote. */
export class PgStockMinimumReader implements StockMinimumReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findMany(keys: readonly StockMinimumKey[]): Promise<readonly StockMinimum[]> {
    if (keys.length === 0) {
      return [];
    }

    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<StockMinimumRow>(
      `select article_id, warehouse_id, minimum
        from stock_minimum
        where company_id = $1
          and (article_id, warehouse_id) in (select * from unnest($2::text[], $3::text[]))`,
      [
        company.value,
        keys.map((key) => key.articleId.value),
        keys.map((key) => key.warehouseId.value),
      ],
    );

    return rows.map(
      (row) =>
        new StockMinimum({
          articleId: row.article_id,
          warehouseId: row.warehouse_id,
          minimum: row.minimum,
        }),
    );
  }
}
