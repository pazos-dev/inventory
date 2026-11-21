import { ArticleError } from '../errors.js';
import { ArticleRules } from '../rules.js';

/** Unidad de conteo del articulo, normalizada a minusculas. */
export class UnitOfMeasure {
  readonly value: string;

  constructor(value: string) {
    if (!ArticleRules.isValidUnitOfMeasure(value)) {
      throw ArticleError.invalidUnitOfMeasure();
    }

    this.value = ArticleRules.normalizeUnitOfMeasure(value);
    Object.freeze(this);
  }

  equals(other: UnitOfMeasure): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
