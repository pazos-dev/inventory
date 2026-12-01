import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores del agregado movimiento.
 *
 * DomainError -> MovementError, con un metodo estatico por caso. La clase del movimiento no
 * aparece aca porque no se declara: se deduce, y lo que puede fallar son los almacenes, la
 * cantidad, la fecha o la identidad.
 */
export class MovementError extends DomainError {
  static invalidId(message = 'movement id must be a non-empty string'): MovementError {
    return new MovementError(message, 'InvalidMovementIdError');
  }

  static invalidQuantity(message = 'movement quantity must be a positive integer'): MovementError {
    return new MovementError(message, 'InvalidMovementQuantityError');
  }

  static invalidOccurredAt(message = 'occurredAt must be a valid Date'): MovementError {
    return new MovementError(message, 'InvalidMovementOccurredAtError');
  }

  static missingWarehouse(
    message = 'a movement needs an origin warehouse, a destination warehouse, or both',
  ): MovementError {
    return new MovementError(message, 'InvalidMovementWarehousesError');
  }

  static selfTransfer(
    message = 'a transfer needs an origin warehouse different from its destination',
  ): MovementError {
    return new MovementError(message, 'InvalidMovementSelfTransferError');
  }

  /**
   * El articulo no existe en el catalogo.
   *
   * No es una regla del movimiento: la deduce el caso de uso, que es el unico que puede preguntar
   * por el catalogo. Vive aca porque el hecho fallido es un movimiento, y quien atrapa
   * `MovementError` no necesita conocer una clase mas.
   */
  static unknownArticle(message = 'the movement article does not exist'): MovementError {
    return new MovementError(message, 'UnknownMovementArticleError');
  }
}
