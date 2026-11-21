import { DomainError } from './domain-error.js';

/**
 * Raiz de los errores de las cantidades.
 *
 * Vive en shared porque `Quantity` la usan varios agregados: un numero que no puede ser una
 * cantidad no es un problema de stock ni de movimiento, es un problema de la cantidad misma.
 * Una sola clase con constructores nombrados: un import, y cada error conserva su nombre.
 */
export class QuantityError extends DomainError {
  static invalid(message = 'quantity must be a non-negative safe integer'): QuantityError {
    return new QuantityError(message, 'InvalidQuantityError');
  }
}
