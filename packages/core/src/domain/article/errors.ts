import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores del agregado articulo.
 *
 * La jerarquia es DomainError -> ArticleError -> error concreto, asi un adaptador puede atrapar
 * "cualquier problema de article" sin enumerar cada caso, y el host atrapar "cualquier error de
 * negocio" sin saber nada del core.
 */
export class ArticleError extends DomainError {}

export class InvalidArticleIdError extends ArticleError {}

export class InvalidArticleSkuError extends ArticleError {}

export class InvalidArticleNameError extends ArticleError {}

export class InvalidArticleUnitOfMeasureError extends ArticleError {}
