import type {
  Location,
  LocationId,
  LocationInsertion,
  LocationWriter,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { LOCATION_COLUMNS, type LocationRow } from './location-row.js';
import { PgLocationReader } from './location-reader.js';

export class PgLocationWriter implements LocationWriter {
  readonly #session: PgSession;
  readonly #locations: PgLocationReader;

  constructor(session: PgSession) {
    this.#session = session;
    this.#locations = new PgLocationReader(session);
  }

  async insert(location: Location): Promise<LocationInsertion> {
    const { rows } = await this.#session.query<LocationRow>(
      // El conflicto se pide por id: dos ubicaciones con el mismo codigo en un almacen son un error
      // del esquema, no una identidad tomada, y tienen que fallar en vez de devolver otra fila.
      `insert into location (${LOCATION_COLUMNS}, code) values ($1, $2, $3, $4)
       on conflict (id) do nothing
       returning ${LOCATION_COLUMNS}`,
      [location.id.value, location.warehouseId.value, [...location.segments], location.code],
    );

    const [inserted] = rows;
    if (inserted !== undefined) {
      return { status: 'inserted' };
    }

    // El conflicto dice que la fila existia; se lee la guardada, no la intentada. Si ya no esta, otra
    // transaccion la borro en el medio y el puerto no tiene una respuesta para eso.
    const stored = await this.#locations.findById(location.id);
    if (stored === null) {
      throw new Error(
        `the location ${location.id.value} was taken and then removed by another transaction`,
      );
    }

    return { status: 'idTaken', location: stored };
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
}
