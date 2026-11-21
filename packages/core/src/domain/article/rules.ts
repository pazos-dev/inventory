import { TextRules } from '../shared/rules/text.js';
import { ArticleError } from './errors.js';

/** Reglas del articulo: que es un SKU, un nombre y una unidad de medida validos. */
export class ArticleRules {
  private constructor() {}

  /** El SKU es el codigo con el que el negocio nombra el articulo. */
  static isValidSku(value: unknown): value is string {
    return TextRules.isNonEmptyText(value);
  }

  /** Se normaliza a mayusculas para que dos cargas del mismo codigo no creen dos articulos. */
  static normalizeSku(value: string): string {
    return TextRules.normalizeText(value).toUpperCase();
  }

  /** El nombre es texto para personas: se recorta y conserva su grafia, o falla. */
  static name(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ArticleError.invalidName();
    }

    return TextRules.normalizeText(value);
  }

  /**
   * Unidad en la que se cuenta el articulo (unidad, caja, kg...). El core no impone catalogo:
   * el anfitrion decide sus codigos y se normalizan a minusculas.
   */
  static isValidUnitOfMeasure(value: unknown): value is string {
    return TextRules.isNonEmptyText(value);
  }

  static normalizeUnitOfMeasure(value: string): string {
    return TextRules.normalizeText(value).toLowerCase();
  }
}
