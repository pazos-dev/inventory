import type { PageQuery, Warehouse, WarehouseId, WarehouseReader } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { toWarehouse, WAREHOUSE_COLUMNS, type WarehouseRow } from './warehouse-row.js';

export class PgWarehouseReader implements WarehouseReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: WarehouseId): Promise<Warehouse | null> {
    const { rows } = await this.#session.query<WarehouseRow>(
      `select ${WAREHOUSE_COLUMNS} from warehouse where id = $1`,
      [id.value],
    );

    const [row] = rows;

    return row === undefined ? null : toWarehouse(row);
  }

  /** Ordena por id: una pagina sin orden explicito depende del plan y no se puede continuar. */
  async list(query: PageQuery): Promise<readonly Warehouse[]> {
    const { rows } = await this.#session.query<WarehouseRow>(
      `select ${WAREHOUSE_COLUMNS} from warehouse order by id limit $1 offset $2`,
      [query.limit, query.offset],
    );

    return rows.map(toWarehouse);
  }
}
