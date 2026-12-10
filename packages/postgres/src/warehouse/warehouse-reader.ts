import type { PageQuery, Warehouse, WarehouseId, WarehouseReader } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { toWarehouse, WAREHOUSE_COLUMNS, type WarehouseRow } from './warehouse-row.js';

export class PgWarehouseReader implements WarehouseReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: WarehouseId): Promise<Warehouse | null> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<WarehouseRow>(
      `select ${WAREHOUSE_COLUMNS} from warehouse where company_id = $1 and id = $2`,
      [company.value, id.value],
    );

    const [row] = rows;

    return row === undefined ? null : toWarehouse(row);
  }

  /** Ordena por id: una pagina sin orden explicito depende del plan y no se puede continuar. */
  async list(query: PageQuery): Promise<readonly Warehouse[]> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<WarehouseRow>(
      `select ${WAREHOUSE_COLUMNS} from warehouse where company_id = $1 ` +
        'order by id limit $2 offset $3',
      [company.value, query.limit, query.offset],
    );

    return rows.map(toWarehouse);
  }
}
