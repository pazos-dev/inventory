import { TextRules } from '../shared/rules/text.js';
import { WarehouseError } from './errors.js';

/** Reglas del almacen. */
export class WarehouseRules {
  private constructor() {}

  /**
   * El nombre es texto para personas: se recorta y conserva su grafia, o falla.
   * No se exige unicidad aca: dos depositos pueden llamarse igual y distinguirse por identidad.
   */
  static name(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw WarehouseError.invalidName();
    }

    return TextRules.normalizeText(value);
  }
}
