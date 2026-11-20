import { DomainError } from './domain-error.js';

/**
 * Raiz de los errores de las cantidades.
 *
 * Vive en shared porque `Quantity` la usan varios agregados: un numero que no puede ser una
 * cantidad no es un problema de stock ni de movimiento, es un problema de la cantidad misma.
 */
export class QuantityError extends DomainError {}

export class InvalidQuantityError extends QuantityError {}
