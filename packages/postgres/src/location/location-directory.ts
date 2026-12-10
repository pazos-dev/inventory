import type { LocationDirectory, LocationId, WarehouseId } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

export class PgLocationDirectory implements LocationDirectory {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  /** El almacen es parte de la pregunta: la ubicacion existe para el par, no por su id solo. */
  async existsIn(warehouseId: WarehouseId, locationId: LocationId): Promise<boolean> {
    const company = this.#session.requireCompany();

    const { rowCount } = await this.#session.query(
      'select 1 from location where company_id = $1 and id = $2 and warehouse_id = $3',
      [company.value, locationId.value, warehouseId.value],
    );

    return (rowCount ?? 0) > 0;
  }
}
