import { isNonEmptyText, normalizeText } from '../shared/rules/text.js';

/**
 * El SKU es el codigo con el que el negocio nombra el articulo. Se normaliza a mayusculas para
 * que dos cargas del mismo codigo no terminen creando dos articulos distintos.
 */
export function isValidSku(value: unknown): value is string {
  return isNonEmptyText(value);
}

export function normalizeSku(value: string): string {
  return normalizeText(value).toUpperCase();
}

/** El nombre es texto para personas: se recorta, pero conserva su grafia. */
export function isValidArticleName(value: unknown): value is string {
  return isNonEmptyText(value);
}

export function normalizeArticleName(value: string): string {
  return normalizeText(value);
}

/**
 * Unidad en la que se cuenta el articulo (unidad, caja, kg...). El core no impone catalogo:
 * el anfitrion decide sus codigos y se normalizan a minusculas.
 */
export function isValidUnitOfMeasure(value: unknown): value is string {
  return isNonEmptyText(value);
}

export function normalizeUnitOfMeasure(value: string): string {
  return normalizeText(value).toLowerCase();
}
