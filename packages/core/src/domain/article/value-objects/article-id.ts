import { isNonEmptyText, normalizeText } from '../../shared/rules/text.js';
import { InvalidArticleIdError } from '../errors.js';

/** Identidad del articulo: dos identificadores con el mismo texto son el mismo articulo. */
export class ArticleId {
  readonly value: string;

  constructor(value: string) {
    if (!isNonEmptyText(value)) {
      throw new InvalidArticleIdError('article id must be a non-empty string');
    }

    this.value = normalizeText(value);
    Object.freeze(this);
  }

  equals(other: ArticleId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
