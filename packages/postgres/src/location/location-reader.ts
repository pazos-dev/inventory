import type {
  Location,
  LocationId,
  LocationReader,
  PageQuery,
  WarehouseId,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { toLocation, LOCATION_COLUMNS, type LocationRow } from './location-row.js';

/**
 * Un cursor que no existe no puede responder una pagina vacia: el que recorre el listado leeria ese
 * vacio como el final y se quedaria con media lista, sin ninguna senal de que le falta el resto.
 * Fallar es la unica respuesta que no pierde filas, y el nombre deja reconocerla.
 */
export class UnknownLocationCursorError extends Error {
  readonly cursor: string;

  constructor(cursor: string) {
    super(`there is no location with id ${cursor}: the listing cannot continue from it`);

    this.name = 'UnknownLocationCursorError';
    this.cursor = cursor;
  }
}

/**
 * Lector de ubicaciones.
 *
 * Las dos lecturas del listado existen porque no prometen lo mismo. La de cursor pagina por keyset: el
 * cursor se traduce por clave primaria a su posicion y la pagina es el tramo siguiente del indice
 * `location_warehouse_id`, asi que cuesta lo mismo al principio que al final. La de `offset` salta lo
 * que el que pide ya leyo, y su costo crece con ese salto: cada viaje recorre desde la primera fila
 * del almacen para descartar lo salteado. Las dos ordenan por id, que es lo que hace que den el mismo
 * recorrido.
 */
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

  /**
   * La pagina que pide el que lista: `limit` filas en orden de id, saltando `offset`.
   *
   * El orden es explicito porque lo comparte con `listByWarehouseAfter`: una pagina sin orden depende
   * del plan y las dos lecturas dejarian de dar el mismo recorrido.
   */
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

  /** Una sola pasada de rango sobre `location_warehouse_id`: no recorre las filas ya devueltas. */
  async listByWarehouseAfter(
    warehouseId: WarehouseId,
    after: LocationId | null,
    limit: number,
  ): Promise<readonly Location[]> {
    const company = this.#session.requireCompany();

    if (after === null) {
      const { rows } = await this.#session.query<LocationRow>(
        `select ${LOCATION_COLUMNS} from location where company_id = $1 and warehouse_id = $2 ` +
          'order by id limit $3',
        [company.value, warehouseId.value, limit],
      );

      return rows.map(toLocation);
    }

    // El subselect resuelve el cursor con la empresa y el almacen de la pagina: el id es unico por
    // empresa, y el almacen deja el subselect en la misma lista que recorre la consulta, asi que la
    // posicion que devuelve es la de esta pagina y no la de otro almacen.
    // La existencia se comprueba siempre y no solo cuando la pagina vuelve vacia: `id > (...)` con un
    // id que no existe devuelve las filas que ordenan despues, y el cursor invalido pasaria como
    // posicion en vez de fallar.
    await this.#requireCursor(warehouseId, after);

    const { rows } = await this.#session.query<LocationRow>(
      `select ${LOCATION_COLUMNS} from location ` +
        'where company_id = $1 and warehouse_id = $2 ' +
        'and id > (select id from location where company_id = $1 and warehouse_id = $2 and id = $3) ' +
        'order by id limit $4',
      [company.value, warehouseId.value, after.value, limit],
    );

    return rows.map(toLocation);
  }

  async #requireCursor(warehouseId: WarehouseId, after: LocationId): Promise<void> {
    const company = this.#session.requireCompany();

    const { rowCount } = await this.#session.query(
      'select 1 from location where company_id = $1 and warehouse_id = $2 and id = $3',
      [company.value, warehouseId.value, after.value],
    );

    if (rowCount === 0) {
      throw new UnknownLocationCursorError(after.value);
    }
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
