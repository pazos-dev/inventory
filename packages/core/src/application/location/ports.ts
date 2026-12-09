import type { Location, LocationId } from '../../domain/location/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';
import type { PageQuery } from '../shared/index.js';

/** Lectura: el core conoce la interfaz, el adaptador decide el motor. */
export interface LocationReader {
  findById(id: LocationId): Promise<Location | null>;

  /**
   * Hasta `limit` ubicaciones del almacen: el caso de uso pide `limit + 1` y recorta para responder
   * `hasMore`. El almacen es parte de la consulta porque la ubicacion solo existe dentro de uno.
   */
  listByWarehouse(warehouseId: WarehouseId, query: PageQuery): Promise<readonly Location[]>;

  /** Si el almacen tiene alguna ubicacion: el borrado del almacen pregunta por el almacen entero. */
  existsInWarehouse(warehouseId: WarehouseId): Promise<boolean>;
}

/**
 * Consulta del directorio de ubicaciones: el registro del movimiento necesita saber si la ubicacion
 * que declara un efecto pertenece al almacen de ese efecto.
 *
 * Responde una sola pregunta por par almacen + ubicacion; una ubicacion de otro almacen es una que
 * no esta. Quien registra el hecho lo pregunta **afuera** de su transaccion, porque la tabla de
 * ubicaciones es de otro modulo.
 */
export interface LocationDirectory {
  existsIn(warehouseId: WarehouseId, locationId: LocationId): Promise<boolean>;
}

/** `idTaken` trae la guardada: el conflicto de identidad no es un error. */
export type LocationInsertion =
  | { readonly status: 'inserted' }
  | { readonly status: 'idTaken'; readonly location: Location };

/**
 * Escritura sin lectura previa. `update` responde si la ubicacion existia, no si cambio algo: un
 * reintento con los mismos datos sigue siendo una escritura y no puede reportarse como ausencia.
 * `delete` responde si borro algo.
 */
export interface LocationWriter {
  insert(location: Location): Promise<LocationInsertion>;
  update(location: Location): Promise<boolean>;
  delete(id: LocationId): Promise<boolean>;
}
