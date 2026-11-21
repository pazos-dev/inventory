import { ArticleError } from '../errors.js';
import { ArticleRules } from '../rules.js';

/** Codigo del articulo, normalizado a mayusculas. */
export class Sku {
  readonly value: string;

  constructor(value: string) {
    if (!ArticleRules.isValidSku(value)) {
      throw ArticleError.invalidSku();
    }

    this.value = ArticleRules.normalizeSku(value);
    Object.freeze(this);
  }

  equals(other: Sku): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
