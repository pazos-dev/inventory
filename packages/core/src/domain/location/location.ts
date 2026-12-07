import { WarehouseId } from '../warehouse/index.js';
import type { CreateLocationDto } from './dto.js';
import { LocationId } from './location-id.js';
import { LocationRules } from './rules.js';

/**
 * Ubicacion fisica dentro de un almacen: estante, nivel, hueco.
 *
 * Entidad: la identidad es el id, y la forma exacta —la lista ordenada de segmentos— es lo que
 * distingue una ubicacion de otra dentro del almacen. El codigo (`E-A-3`) es una representacion
 * derivada de esa forma, no un dato de entrada: aceptarlo dejaria un codigo que no dice lo mismo
 * que los segmentos, y dos fuentes de verdad sobre la misma ubicacion.
 *
 * Todavia no participa de la identidad de la existencia: la existencia se sigue contando por
 * articulo + almacen + lote. Enlazarla con el registro de movimientos es una decision posterior,
 * no un efecto de que la ubicacion exista.
 */
export class Location {
  readonly id: LocationId;
  readonly warehouseId: WarehouseId;
  readonly segments: readonly string[];
  readonly code: string;

  constructor(dto: CreateLocationDto) {
    this.id = new LocationId(dto.id);
    this.warehouseId = new WarehouseId(dto.warehouseId);
    this.segments = LocationRules.segments(dto.segments);
    this.code = this.segments.join(LocationRules.SEPARATOR);
    Object.freeze(this);
  }

  /** Igualdad por identidad: la forma puede cambiar, la identidad no. */
  equals(other: Location): boolean {
    return this.id.equals(other.id);
  }
}
