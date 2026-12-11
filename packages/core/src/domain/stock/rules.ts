import { LocationId } from '../location/index.js';
import { NumberRules } from '../shared/rules/number.js';
import { Quantity } from '../shared/value-objects/quantity.js';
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

  /**
   * Version de la existencia: cuantas escrituras lleva contadas.
   *
   * Ausente es `0`, la version de la identidad que todavia no tiene fila, porque la ausencia cuenta
   * como cero. El numero que no puede ser una cuenta falla al construir en vez de esconderse.
   */
  static version(value: number | null | undefined): number {
    if (value === null || value === undefined) {
      return 0;
    }

    if (!NumberRules.isNonNegativeInteger(value)) {
      throw StockError.invalidVersion();
    }

    return value;
  }

  /**
   * Minimo declarado o ninguno: `0` y `null` son lo mismo, asi hay una sola forma de decir que el
   * par no avisa. Un numero que no puede ser una cantidad falla en vez de quedar como un minimo
   * que nunca se alcanza.
   */
  static minimumOrNull(value: number | null): Quantity | null {
    if (value === null || value === 0) {
      return null;
    }

    if (!NumberRules.isNonNegativeInteger(value)) {
      throw StockError.invalidMinimum();
    }

    return new Quantity(value);
  }

  /** El minimo se cumple cuando el total del par lo alcanza: justo en el minimo no hay aviso. */
  static isBelowMinimum(available: Quantity, minimum: Quantity): boolean {
    return available.value < minimum.value;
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

  /**
   * Ubicacion presente o ausente: `null` y `undefined` son "sin ubicar"; el resto se valida como
   * ubicacion.
   */
  static locationOrNull(value: string | null | undefined): LocationId | null {
    return value === null || value === undefined ? null : new LocationId(value);
  }

  /** La ausencia de ubicacion es un valor con el que se compara, no un caso aparte. */
  static sameLocation(first: LocationId | null, second: LocationId | null): boolean {
    if (first === null || second === null) {
      return first === second;
    }

    return first.equals(second);
  }
}
