import { ApplicationError } from '../errors/application-error.js';

/**
 * Errores de la paginacion de los listados.
 *
 * Un limite fuera de rango o un desplazamiento negativo son un error de quien llama, no un listado
 * vacio: devolver `[]` escondaria el pedido mal armado.
 */
export class PaginationError extends ApplicationError {
  static invalidLimit(max: number): PaginationError {
    return new PaginationError(
      `limit must be an integer between 1 and ${max}`,
      'InvalidPageLimitError',
    );
  }

  static invalidOffset(): PaginationError {
    return new PaginationError('offset must be a non-negative integer', 'InvalidPageOffsetError');
  }
}
