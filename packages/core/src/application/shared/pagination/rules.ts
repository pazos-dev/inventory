import { PaginationError } from './errors.js';

/**
 * Reglas de paginacion de los listados.
 *
 * El techo vive en el core: sin el, un listado puede pedir la tabla entera y el adaptador no tiene
 * con que negarse.
 */
export class PaginationRules {
  private constructor() {}

  static readonly MAX_LIMIT = 100;

  /**
   * El techo de un flujo: mas alto que el de un listado porque nadie lo mira pagina por pagina, y
   * porque paginar de a cien un historial de un millon es diez mil viajes.
   */
  static readonly MAX_STREAM_LIMIT = 1000;

  static limit(value: unknown): number {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > PaginationRules.MAX_LIMIT
    ) {
      throw PaginationError.invalidLimit(PaginationRules.MAX_LIMIT);
    }

    return value;
  }

  static streamLimit(value: unknown): number {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > PaginationRules.MAX_STREAM_LIMIT
    ) {
      throw PaginationError.invalidLimit(PaginationRules.MAX_STREAM_LIMIT);
    }

    return value;
  }

  static offset(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw PaginationError.invalidOffset();
    }

    return value;
  }
}
