import type {
  Location,
  LocationId,
  LocationInsertion,
  LocationWriter,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { toLocation, type LocationRow } from './location-row.js';

export class PgLocationWriter implements LocationWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(location: Location): Promise<LocationInsertion> {
    const { rows } = await this.#session.query<LocationRow>(
      // El conflicto se pide por id: dos ubicaciones con el mismo codigo en un almacen son un error
      // del esquema, no una identidad tomada, y tienen que fallar en vez de devolver otra fila.
      `insert into location (id, warehouse_id, segments, code) values ($1, $2, $3, $4)
       on conflict (id) do nothing
       returning id, warehouse_id, segments`,
      [location.id.value, location.warehouseId.value, [...location.segments], location.code],
    );

    const [inserted] = rows;
    if (inserted !== undefined) {
      return { status: 'inserted' };
    }

    // El conflicto dice que la fila existia; se lee la guardada, no la intentada.
    return { status: 'idTaken', location: await this.#stored(location.id) };
  }

  /**
   * El almacen no se actualiza: mover la ubicacion dejaria las existencias apuntando al almacen
   * viejo con el mismo id. La forma si cambia, y con ella el codigo derivado.
   */
  async update(location: Location): Promise<boolean> {
    const { rowCount } = await this.#session.query(
      'update location set segments = $2, code = $3 where id = $1',
      [location.id.value, [...location.segments], location.code],
    );

    return (rowCount ?? 0) > 0;
  }

  async delete(id: LocationId): Promise<boolean> {
    const { rowCount } = await this.#session.query(
      'delete from location where id = $1',
      [id.value],
    );

    return (rowCount ?? 0) > 0;
  }

  /**
   * Solo se llega aca con un conflicto de identidad, que implica una fila. Si ya no esta, otra
   * transaccion la borro en el medio y el puerto no tiene una respuesta para eso.
   */
  async #stored(id: LocationId): Promise<Location> {
    const { rows } = await this.#session.query<LocationRow>(
      'select id, warehouse_id, segments from location where id = $1',
      [id.value],
    );

    const [row] = rows;
    if (row === undefined) {
      throw new Error(`the location ${id.value} was taken and then removed by another transaction`);
    }

    return toLocation(row);
  }
}
