import type {
  Location,
  LocationId,
  LocationReader,
  PageQuery,
  WarehouseId,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { toLocation, type LocationRow } from './location-row.js';

const COLUMNS = 'id, warehouse_id, segments';

export class PgLocationReader implements LocationReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: LocationId): Promise<Location | null> {
    const { rows } = await this.#session.query<LocationRow>(
      `select ${COLUMNS} from location where id = $1`,
      [id.value],
    );

    const [row] = rows;

    return row === undefined ? null : toLocation(row);
  }

  /** Ordena por id: una pagina sin orden explicito depende del plan y no se puede continuar. */
  async listByWarehouse(
    warehouseId: WarehouseId,
    query: PageQuery,
  ): Promise<readonly Location[]> {
    const { rows } = await this.#session.query<LocationRow>(
      `select ${COLUMNS} from location where warehouse_id = $1 order by id limit $2 offset $3`,
      [warehouseId.value, query.limit, query.offset],
    );

    return rows.map(toLocation);
  }

  async existsInWarehouse(warehouseId: WarehouseId): Promise<boolean> {
    const { rowCount } = await this.#session.query(
      'select 1 from location where warehouse_id = $1 limit 1',
      [warehouseId.value],
    );

    return (rowCount ?? 0) > 0;
  }
}
