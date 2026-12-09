import type {
  Warehouse,
  WarehouseId,
  WarehouseInsertion,
  WarehouseWriter,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { WAREHOUSE_COLUMNS, type WarehouseRow } from './warehouse-row.js';
import { PgWarehouseReader } from './warehouse-reader.js';

export class PgWarehouseWriter implements WarehouseWriter {
  readonly #session: PgSession;
  readonly #warehouses: PgWarehouseReader;

  constructor(session: PgSession) {
    this.#session = session;
    this.#warehouses = new PgWarehouseReader(session);
  }

  async insert(warehouse: Warehouse): Promise<WarehouseInsertion> {
    const { rows } = await this.#session.query<WarehouseRow>(
      `insert into warehouse (${WAREHOUSE_COLUMNS}) values ($1, $2)
       on conflict (id) do nothing
       returning ${WAREHOUSE_COLUMNS}`,
      [warehouse.id.value, warehouse.name],
    );

    const [inserted] = rows;
    if (inserted !== undefined) {
      return { status: 'inserted' };
    }

    // El conflicto dice que la fila existia; se lee la guardada, no la intentada. Si ya no esta, otra
    // transaccion la borro en el medio y el puerto no tiene una respuesta para eso.
    const stored = await this.#warehouses.findById(warehouse.id);
    if (stored === null) {
      throw new Error(
        `the warehouse ${warehouse.id.value} was taken and then removed by another transaction`,
      );
    }

    return { status: 'idTaken', warehouse: stored };
  }

  /** El booleano responde si el almacen existia: repetir los mismos datos sigue siendo escritura. */
  async update(warehouse: Warehouse): Promise<boolean> {
    const { rowCount } = await this.#session.query(
      'update warehouse set name = $2 where id = $1',
      [warehouse.id.value, warehouse.name],
    );

    return (rowCount ?? 0) > 0;
  }

  async delete(id: WarehouseId): Promise<boolean> {
    const { rowCount } = await this.#session.query(
      'delete from warehouse where id = $1',
      [id.value],
    );

    return (rowCount ?? 0) > 0;
  }
}
