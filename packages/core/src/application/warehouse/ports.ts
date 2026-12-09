import type { Warehouse, WarehouseId } from '../../domain/warehouse/index.js';
import type { PageQuery } from '../shared/index.js';

/** Lectura: el core conoce la interfaz, el adaptador decide el motor. */
export interface WarehouseReader {
  findById(id: WarehouseId): Promise<Warehouse | null>;

  /** Hasta `limit` almacenes: el caso de uso pide `limit + 1` y recorta para responder `hasMore`. */
  list(query: PageQuery): Promise<readonly Warehouse[]>;
}

/** `idTaken` trae el guardado: el conflicto de identidad no es un error. */
export type WarehouseInsertion =
  | { readonly status: 'inserted' }
  | { readonly status: 'idTaken'; readonly warehouse: Warehouse };

/**
 * Escritura sin lectura previa. `update` responde si el almacen existia, no si cambio algo: un
 * reintento con los mismos datos sigue siendo una escritura y no puede reportarse como ausencia.
 * `delete` responde si borro algo.
 */
export interface WarehouseWriter {
  insert(warehouse: Warehouse): Promise<WarehouseInsertion>;
  update(warehouse: Warehouse): Promise<boolean>;
  delete(id: WarehouseId): Promise<boolean>;
}
