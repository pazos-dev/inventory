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

  static offset(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw PaginationError.invalidOffset();
    }

    return value;
  }
}
