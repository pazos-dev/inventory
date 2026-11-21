import { TextRules } from '../../shared/rules/text.js';
import { ArticleError } from '../errors.js';

/** Identidad del articulo: dos identificadores con el mismo texto son el mismo articulo. */
export class ArticleId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw ArticleError.invalidId();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: ArticleId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
