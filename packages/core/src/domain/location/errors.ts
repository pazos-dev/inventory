import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores de la ubicacion fisica.
 *
 * Misma jerarquia que el resto: DomainError -> LocationError, con un metodo estatico por caso.
 */
export class LocationError extends DomainError {
  static invalidId(message = 'location id must be a non-empty string'): LocationError {
    return new LocationError(message, 'InvalidLocationIdError');
  }

  static emptySegments(
    message = 'location segments must be a non-empty list of non-empty strings',
  ): LocationError {
    return new LocationError(message, 'EmptyLocationSegmentsError');
  }

  // El techo y el separador llegan desde la regla: el mensaje no puede decir otro numero.
  static tooManySegments(max: number): LocationError {
    return new LocationError(
      `location cannot have more than ${max} segments`,
      'TooManyLocationSegmentsError',
    );
  }

  static separatorInSegment(separator: string): LocationError {
    return new LocationError(
      `location segments cannot contain the separator "${separator}"`,
      'LocationSegmentSeparatorError',
    );
  }
}
