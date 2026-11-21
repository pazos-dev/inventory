import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores del agregado almacen.
 *
 * Misma jerarquia que el resto: DomainError -> WarehouseError, con un metodo estatico por caso.
 */
export class WarehouseError extends DomainError {
  static invalidId(message = 'warehouse id must be a non-empty string'): WarehouseError {
    return new WarehouseError(message, 'InvalidWarehouseIdError');
  }

  static invalidName(message = 'warehouse name must be a non-empty string'): WarehouseError {
    return new WarehouseError(message, 'InvalidWarehouseNameError');
  }
}
