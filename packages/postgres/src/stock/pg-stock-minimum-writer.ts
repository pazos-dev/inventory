import type { StockMinimum, StockMinimumKey, StockMinimumWriter } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

/** Escritura de minimos: la clave es el par, asi que `save` es un upsert y no un alta. */
export class PgStockMinimumWriter implements StockMinimumWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async save(minimum: StockMinimum): Promise<void> {
    const company = this.#session.requireCompany();

    // `minimum` nulo entra como null: la entidad ya normalizo el cero a «sin minimo» y el check de
    // la tabla solo acepta lo positivo.
    await this.#session.query(
      `insert into stock_minimum (company_id, article_id, warehouse_id, minimum)
        values ($1, $2, $3, $4)
        on conflict (company_id, article_id, warehouse_id) do update set minimum = excluded.minimum`,
      [
        company.value,
        minimum.articleId.value,
        minimum.warehouseId.value,
        minimum.minimum?.value ?? null,
      ],
    );
  }

  async remove(key: StockMinimumKey): Promise<void> {
    const company = this.#session.requireCompany();

    // Borrar lo que no esta no es un error: el par sin minimo es el estado que ya se pedia.
    await this.#session.query(
      'delete from stock_minimum where company_id = $1 and article_id = $2 and warehouse_id = $3',
      [company.value, key.articleId.value, key.warehouseId.value],
    );
  }
}
