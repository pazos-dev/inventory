import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores del agregado articulo.
 *
 * La jerarquia es DomainError -> ArticleError, y cada caso se construye con un metodo estatico
 * nombrado: un solo import, y el error sigue diciendo cual regla se rompio en `error.name`.
 */
export class ArticleError extends DomainError {
  static invalidId(message = 'article id must be a non-empty string'): ArticleError {
    return new ArticleError(message, 'InvalidArticleIdError');
  }

  static invalidSku(message = 'sku must be a non-empty string'): ArticleError {
    return new ArticleError(message, 'InvalidArticleSkuError');
  }

  static invalidName(message = 'article name must be a non-empty string'): ArticleError {
    return new ArticleError(message, 'InvalidArticleNameError');
  }

  static invalidUnitOfMeasure(message = 'unitOfMeasure must be a non-empty string'): ArticleError {
    return new ArticleError(message, 'InvalidArticleUnitOfMeasureError');
  }
}
