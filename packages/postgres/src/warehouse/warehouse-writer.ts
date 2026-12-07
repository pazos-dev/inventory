import type {
  Warehouse,
  WarehouseId,
  WarehouseInsertion,
  WarehouseWriter,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { toWarehouse, type WarehouseRow } from './warehouse-row.js';

export class PgWarehouseWriter implements WarehouseWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(warehouse: Warehouse): Promise<WarehouseInsertion> {
    const { rows } = await this.#session.query<WarehouseRow>(
      `insert into warehouse (id, name) values ($1, $2)
       on conflict (id) do nothing
       returning id, name`,
      [warehouse.id.value, warehouse.name],
    );

    const [inserted] = rows;
    if (inserted !== undefined) {
      return { status: 'inserted' };
    }

    // El conflicto dice que la fila existia; se lee la guardada, no la intentada.
    return { status: 'idTaken', warehouse: await this.#stored(warehouse.id) };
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

  /**
   * Solo se llega aca con un conflicto de identidad, que implica una fila. Si ya no esta, otra
   * transaccion la borro en el medio y el puerto no tiene una respuesta para eso.
   */
  async #stored(id: WarehouseId): Promise<Warehouse> {
    const { rows } = await this.#session.query<WarehouseRow>(
      'select id, name from warehouse where id = $1',
      [id.value],
    );

    const [row] = rows;
    if (row === undefined) {
      throw new Error(`the warehouse ${id.value} was taken and then removed by another transaction`);
    }

    return toWarehouse(row);
  }
}
