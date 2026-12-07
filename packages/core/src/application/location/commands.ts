import {
  Location,
  LocationId,
  type CreateLocationDto,
  type UpdateLocationDto,
} from '../../domain/location/index.js';
import type { LocationReader, LocationWriter } from './ports.js';

/** Repetir el alta no es un hecho nuevo: `idTaken` devuelve la ubicacion que ya estaba. */
export type LocationCreation =
  | { readonly status: 'created'; readonly location: Location }
  | { readonly status: 'idTaken'; readonly location: Location };

export class LocationCommands {
  private constructor() {}

  static async create(
    writer: LocationWriter,
    dto: CreateLocationDto,
  ): Promise<LocationCreation> {
    const location = new Location(dto);

    const insertion = await writer.insert(location);
    if (insertion.status === 'idTaken') {
      return { status: 'idTaken', location: insertion.location };
    }

    return { status: 'created', location };
  }

  /**
   * Cambia la forma, nunca el almacen: el DTO de cambio ni siquiera puede nombrar otro almacen.
   *
   * El almacen guardado se lee antes de escribir porque moverlo dejaria las existencias y los
   * efectos apuntando al almacen viejo con el mismo id de ubicacion.
   */
  static async update(
    reader: LocationReader,
    writer: LocationWriter,
    dto: UpdateLocationDto,
  ): Promise<Location | null> {
    const stored = await reader.findById(new LocationId(dto.id));
    if (stored === null) {
      return null;
    }

    const location = new Location({
      id: stored.id.value,
      warehouseId: stored.warehouseId.value,
      segments: dto.segments,
    });

    // El booleano dice si la ubicacion existia, no si cambio algo: repetir los mismos datos la devuelve.
    return (await writer.update(location)) ? location : null;
  }

  static async remove(writer: LocationWriter, id: string): Promise<boolean> {
    return writer.delete(new LocationId(id));
  }
}
