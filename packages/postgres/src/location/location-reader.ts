import type {
  Location,
  LocationId,
  LocationReader,
  PageQuery,
  WarehouseId,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { toLocation, LOCATION_COLUMNS, type LocationRow } from './location-row.js';

export class PgLocationReader implements LocationReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: LocationId): Promise<Location | null> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<LocationRow>(
      `select ${LOCATION_COLUMNS} from location where company_id = $1 and id = $2`,
      [company.value, id.value],
    );

    const [row] = rows;

    return row === undefined ? null : toLocation(row);
  }

  /** Ordena por id: una pagina sin orden explicito depende del plan y no se puede continuar. */
  async listByWarehouse(
    warehouseId: WarehouseId,
    query: PageQuery,
  ): Promise<readonly Location[]> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<LocationRow>(
      `select ${LOCATION_COLUMNS} from location where company_id = $1 and warehouse_id = $2 ` +
        'order by id limit $3 offset $4',
      [company.value, warehouseId.value, query.limit, query.offset],
    );

    return rows.map(toLocation);
  }

  async existsInWarehouse(warehouseId: WarehouseId): Promise<boolean> {
    const company = this.#session.requireCompany();

    const { rowCount } = await this.#session.query(
      'select 1 from location where company_id = $1 and warehouse_id = $2 limit 1',
      [company.value, warehouseId.value],
    );

    return (rowCount ?? 0) > 0;
  }
}
