import type { Quantity } from '../shared/value-objects/quantity.js';
import { StockError } from './errors.js';

/** Reglas de la existencia. */
export class StockRules {
  private constructor() {}

  /**
   * Resta si la existencia alcanza; si no, falla y no devuelve saldo parcial.
   *
   * La regla decide y falla: el agregado no pregunta primero para despues restar.
   */
  static quantityAfterDecrease(available: Quantity, requested: Quantity): Quantity {
    if (requested.value > available.value) {
      throw StockError.insufficientStock(available.value, requested.value);
    }

    return available.subtract(requested);
  }
}
