import { isNonEmptyText, normalizeText } from '../shared/rules/text.js';

/**
 * El nombre del almacen es texto para personas: se recorta y conserva su grafia.
 * No se exige unicidad aca: dos depositos pueden llamarse igual y distinguirse por identidad.
 */
export function isValidWarehouseName(value: unknown): value is string {
  return isNonEmptyText(value);
}

export function normalizeWarehouseName(value: string): string {
  return normalizeText(value);
}
