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
