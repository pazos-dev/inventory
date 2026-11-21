/** Reglas numericas que comparten las entidades. */
export class NumberRules {
  private constructor() {}

  /** Entero exacto y seguro: fuera de este rango los calculos dejan de ser confiables. */
  static isSafeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value);
  }

  /** Entero que representa una existencia: nunca negativo. */
  static isNonNegativeInteger(value: unknown): value is number {
    return NumberRules.isSafeInteger(value) && value >= 0;
  }

  /** Entero de un hecho que mueve existencia: mayor que cero. */
  static isPositiveInteger(value: unknown): value is number {
    return NumberRules.isSafeInteger(value) && value > 0;
  }
}
