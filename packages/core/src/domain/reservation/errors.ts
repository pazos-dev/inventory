import { DomainError } from '../shared/errors/domain-error.js';
import type { ReservationStatus } from './status.js';

/**
 * Raiz de los errores del agregado reserva.
 *
 * Misma jerarquia que el resto: DomainError -> ReservationError, con un metodo estatico por caso.
 */
export class ReservationError extends DomainError {
  static invalidId(message = 'reservation id must be a non-empty string'): ReservationError {
    return new ReservationError(message, 'InvalidReservationIdError');
  }

  /** La cantidad reservada es positiva: reservar cero o menos no compromete nada. */
  static invalidQuantity(
    message = 'reservation quantity must be a positive integer',
  ): ReservationError {
    return new ReservationError(message, 'InvalidReservationQuantityError');
  }

  static invalidReference(
    message = 'reservation reference must be a non-empty string',
  ): ReservationError {
    return new ReservationError(message, 'InvalidReservationReferenceError');
  }

  /** `null` es "no vence"; una fecha que no es fecha no puede ser un vencimiento. */
  static invalidExpiresAt(
    message = 'reservation expiresAt must be a valid date or null',
  ): ReservationError {
    return new ReservationError(message, 'InvalidReservationExpiresAtError');
  }

  static invalidStatus(message = 'reservation status is not a known status'): ReservationError {
    return new ReservationError(message, 'InvalidReservationStatusError');
  }

  /** El mensaje nombra los dos extremos: quien la atrapa sabe de donde a donde se intento mover. */
  static invalidTransition(from: ReservationStatus, to: ReservationStatus): ReservationError {
    return new ReservationError(
      `a reservation cannot move from ${from} to ${to}`,
      'InvalidReservationTransitionError',
    );
  }
}
