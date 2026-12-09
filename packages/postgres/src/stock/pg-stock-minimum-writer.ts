import type { StockMinimum, StockMinimumKey, StockMinimumWriter } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

/** Escritura de minimos: la clave es el par, asi que `save` es un upsert y no un alta. */
export class PgStockMinimumWriter implements StockMinimumWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async save(minimum: StockMinimum): Promise<void> {
    // `minimum` nulo entra como null: la entidad ya normalizo el cero a «sin minimo» y el check de
    // la tabla solo acepta lo positivo.
    await this.#session.query(
      `insert into stock_minimum (article_id, warehouse_id, minimum)
        values ($1, $2, $3)
        on conflict (article_id, warehouse_id) do update set minimum = excluded.minimum`,
      [minimum.articleId.value, minimum.warehouseId.value, minimum.minimum?.value ?? null],
    );
  }

  async remove(key: StockMinimumKey): Promise<void> {
    // Borrar lo que no esta no es un error: el par sin minimo es el estado que ya se pedia.
    await this.#session.query(
      'delete from stock_minimum where article_id = $1 and warehouse_id = $2',
      [key.articleId.value, key.warehouseId.value],
    );
  }
}
