import { ArticleIdError } from '../errors/article-id-errors.js';
import { TextRules } from '../rules/text.js';

/**
 * Referencia al articulo del motor de catalogo.
 *
 * El inventario no define el articulo, su SKU, su nombre ni su unidad: guarda la clave con la que
 * el catalogo lo identifica. Aca se recorta, porque dos cargas del mismo identificador tienen que
 * referirse al mismo articulo; el formato del codigo y su unicidad son responsabilidad del catalogo.
 */
export class ArticleId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw ArticleIdError.invalid();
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
