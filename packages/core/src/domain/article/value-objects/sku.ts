import { InvalidArticleSkuError } from '../errors.js';
import { isValidSku, normalizeSku } from '../rules.js';

/** Codigo del articulo, normalizado a mayusculas. */
export class Sku {
  readonly value: string;

  constructor(value: string) {
    if (!isValidSku(value)) {
      throw new InvalidArticleSkuError('sku must be a non-empty string');
    }

    this.value = normalizeSku(value);
    Object.freeze(this);
  }

  equals(other: Sku): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
