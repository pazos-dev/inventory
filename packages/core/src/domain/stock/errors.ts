import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores del agregado existencia.
 *
 * DomainError -> StockError, con un metodo estatico por caso. La falta de existencia es un error
 * de negocio, no un valor especial: quien pide sacar mas de lo que hay se entera con una excepcion
 * tipada que dice cuanto habia y cuanto se pidio.
 */
export class StockError extends DomainError {
  static insufficientStock(available: number, requested: number): StockError {
    return new StockError(
      `insufficient stock: available ${available}, requested ${requested}`,
      'InsufficientStockError',
    );
  }
}
