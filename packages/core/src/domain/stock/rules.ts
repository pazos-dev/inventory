import type { Quantity } from '../shared/value-objects/quantity.js';

/**
 * Una salida es posible cuando la existencia cubre lo pedido.
 *
 * Regla pura y sin excepciones: la decision de fallar la toma el agregado, no la regla.
 */
export function canCover(available: Quantity, requested: Quantity): boolean {
  return requested.value <= available.value;
}
