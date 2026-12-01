import { DomainError } from './domain-error.js';

/**
 * Raiz de los errores de la referencia de articulo.
 *
 * Vive en shared porque el articulo pertenece al motor de catalogo: aca solo hay una clave que
 * apunta hacia alla. Una clave que no puede ser una referencia no es un problema de stock ni de
 * movimiento, es un problema de la referencia misma. Una sola clase con constructores nombrados:
 * un import, y cada error conserva su nombre.
 */
export class ArticleIdError extends DomainError {
  static invalid(message = 'article id must be a non-empty string'): ArticleIdError {
    return new ArticleIdError(message, 'InvalidArticleIdError');
  }
}
