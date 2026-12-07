import type { LocationId } from '../../domain/location/index.js';
import { ApplicationError } from '../shared/errors/application-error.js';

/**
 * La ubicacion todavia guarda existencias, asi que no se puede borrar.
 *
 * Borrarla dejaria existencias y efectos de movimientos apuntando a una ubicacion que ya no esta.
 * Lo decide el caso de uso y no el dominio porque la existencia se lee por un puerto.
 */
export class LocationInUseError extends ApplicationError {
  readonly locationId: LocationId;

  private constructor(message: string, name: string, locationId: LocationId) {
    super(message, name);
    this.locationId = locationId;
  }

  static holdsStock(locationId: LocationId): LocationInUseError {
    return new LocationInUseError(
      `the location ${locationId.value} still holds stock`,
      'LocationInUseError',
      locationId,
    );
  }
}
