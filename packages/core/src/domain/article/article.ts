import type { CreateArticleDto } from './dto.js';
import { ArticleRules } from './rules.js';
import { ArticleId } from './value-objects/article-id.js';
import { Sku } from './value-objects/sku.js';
import { UnitOfMeasure } from './value-objects/unit-of-measure.js';

/**
 * Articulo inventariable.
 *
 * Entidad: tiene identidad propia y dos articulos con el mismo identificador son el mismo
 * articulo, aunque cambien sus datos.
 *
 * El constructor solo asigna: cada dato pasa por su objeto de valor o por su regla, y esa regla es
 * la que valida o falla. Asi un `Article` que existe es un `Article` valido.
 */
export class Article {
  readonly id: ArticleId;
  readonly sku: Sku;
  readonly name: string;
  readonly unitOfMeasure: UnitOfMeasure;

  constructor(dto: CreateArticleDto) {
    this.id = new ArticleId(dto.id);
    this.sku = new Sku(dto.sku);
    this.name = ArticleRules.name(dto.name);
    this.unitOfMeasure = new UnitOfMeasure(dto.unitOfMeasure);
    Object.freeze(this);
  }

  /** Igualdad por identidad: los datos pueden cambiar, la identidad no. */
  equals(other: Article): boolean {
    return this.id.equals(other.id);
  }
}
