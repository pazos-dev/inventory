import type { Quantity } from '../shared/value-objects/quantity.js';
import { StockError } from './errors.js';
import { LotId } from './value-objects/lot-id.js';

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

  /** Lote presente o ausente: `null` y `undefined` son "sin lote"; el resto se valida como lote. */
  static lotOrNull(value: string | null | undefined): LotId | null {
    return value === null || value === undefined ? null : new LotId(value);
  }

  /** La ausencia de lote es un valor con el que se compara, no un caso aparte. */
  static sameLot(first: LotId | null, second: LotId | null): boolean {
    if (first === null || second === null) {
      return first === second;
    }

    return first.equals(second);
  }
}
