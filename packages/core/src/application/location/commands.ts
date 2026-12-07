import { Location, LocationId, type CreateLocationDto } from '../../domain/location/index.js';
import type { LocationWriter } from './ports.js';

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

  /** La identidad no se cambia: el DTO de alta describe a la ubicacion completa. */
  static async update(writer: LocationWriter, dto: CreateLocationDto): Promise<Location | null> {
    const location = new Location(dto);

    // El booleano dice si la ubicacion existia, no si cambio algo: repetir los mismos datos la devuelve.
    return (await writer.update(location)) ? location : null;
  }

  static async remove(writer: LocationWriter, id: string): Promise<boolean> {
    return writer.delete(new LocationId(id));
  }
}
