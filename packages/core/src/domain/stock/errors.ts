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

  /** Un minimo que no puede ser una cantidad no se guarda a medias: se rechaza al construirlo. */
  static invalidMinimum(
    message = 'stock minimum must be a non-negative safe integer',
  ): StockError {
    return new StockError(message, 'InvalidStockMinimumError');
  }

  /** Una version que no puede ser una cuenta de escrituras se rechaza al construirla. */
  static invalidVersion(message = 'stock version must be a non-negative safe integer'): StockError {
    return new StockError(message, 'InvalidStockVersionError');
  }
}

/**
 * Raiz de los errores del lote.
 *
 * Una clave que no puede ser un lote no es un problema de existencia ni de movimiento, es un
 * problema del lote mismo; por eso tiene su clase, igual que `ArticleIdError`.
 */
export class LotIdError extends DomainError {
  static invalid(message = 'lot id must be a non-empty string'): LotIdError {
    return new LotIdError(message, 'InvalidLotIdError');
  }
}
