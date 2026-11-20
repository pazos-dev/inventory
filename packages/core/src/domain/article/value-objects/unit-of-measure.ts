import { InvalidArticleUnitOfMeasureError } from '../errors.js';
import { isValidUnitOfMeasure, normalizeUnitOfMeasure } from '../rules.js';

/** Unidad de conteo del articulo, normalizada a minusculas. */
export class UnitOfMeasure {
  readonly value: string;

  constructor(value: string) {
    if (!isValidUnitOfMeasure(value)) {
      throw new InvalidArticleUnitOfMeasureError('unitOfMeasure must be a non-empty string');
    }

    this.value = normalizeUnitOfMeasure(value);
    Object.freeze(this);
  }

  equals(other: UnitOfMeasure): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
