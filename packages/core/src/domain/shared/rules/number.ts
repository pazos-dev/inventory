/** Entero exacto y seguro: fuera de este rango los calculos dejan de ser confiables. */
export function isSafeIntegerNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** Entero que representa una existencia: nunca negativo. */
export function isNonNegativeInteger(value: unknown): value is number {
  return isSafeIntegerNumber(value) && value >= 0;
}
