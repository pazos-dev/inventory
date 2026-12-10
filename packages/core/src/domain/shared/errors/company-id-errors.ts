import { DomainError } from './domain-error.js';

/**
 * Raiz de los errores de la referencia de empresa.
 *
 * Vive en shared por la misma razon que `ArticleIdError`: la empresa pertenece a otro motor y aca
 * solo hay una clave que apunta hacia alla. Una clave que no puede ser una referencia no es un
 * problema de almacen ni de existencia, es un problema de la referencia misma.
 */
export class CompanyIdError extends DomainError {
  static invalid(message = 'company id must be a non-empty string'): CompanyIdError {
    return new CompanyIdError(message, 'InvalidCompanyIdError');
  }
}
