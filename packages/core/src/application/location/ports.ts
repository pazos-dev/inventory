import type { Location, LocationId } from '../../domain/location/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';
import type { PageQuery } from '../shared/index.js';

/** Lectura: el core conoce la interfaz, el adaptador decide el motor. */
export interface LocationReader {
  findById(id: LocationId): Promise<Location | null>;

  /**
   * Una pagina de las ubicaciones del almacen **en orden de id**, por `limit`/`offset`: la pantalla
   * que pregunta por la pagina que le toca no lleva cursor.
   *
   * El orden es parte del contrato y no un detalle del adaptador: es el mismo que declara
   * `listByWarehouseAfter`, que es lo que hace que las dos lecturas den el mismo recorrido.
   * Concatenar estas paginas y caminar con el cursor son la misma secuencia, y el contrato lo exige
   * con un caso; sin ese orden serian dos listas distintas y quien recorre leeria la que eligio.
   *
   * Hasta `limit` ubicaciones: el caso de uso pide `limit + 1` y recorta para responder `hasMore`. Un
   * `offset` mas alla del final es una pagina vacia, que es el final del listado. El almacen es parte
   * de la consulta porque la ubicacion solo existe dentro de uno.
   */
  listByWarehouse(warehouseId: WarehouseId, query: PageQuery): Promise<readonly Location[]>;

  /**
   * Una pagina de las ubicaciones del almacen **en orden de id**, despues de ese cursor: `null`
   * arranca en la primera.
   *
   * Pagina por keyset y no por `offset`: el cursor es el id de la ultima fila devuelta y la pagina
   * siguiente es el tramo que va despues, asi que cuesta lo mismo al principio que al final, mientras
   * que con `offset` cada viaje recorre lo ya leido para descartarlo. Las dos lecturas existen porque
   * no prometen lo mismo —con `offset` una fila insertada antes del punto repetiria o saltearia una
   * fila, con cursor no—, y comparten el orden para que el recorrido sea el mismo.
   *
   * El cursor es una ubicacion **de ese almacen**: el listado es el del almacen entero y el de otro no
   * esta en su secuencia.
   *
   * Hasta `limit` ubicaciones: el caso de uso pide `limit + 1` y recorta para responder `hasMore`. Una
   * pagina vacia es el final del listado.
   *
   * Un cursor que no existe no puede responder una pagina vacia: eso cortaria el listado en silencio y
   * quien lo recorre creeria haber llegado al final. El adaptador falla.
   */
  listByWarehouseAfter(
    warehouseId: WarehouseId,
    after: LocationId | null,
    limit: number,
  ): Promise<readonly Location[]>;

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
