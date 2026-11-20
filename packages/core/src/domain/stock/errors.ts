import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores del agregado existencia.
 *
 * DomainError -> StockError -> error concreto. La falta de existencia es un error de negocio, no
 * un valor especial: quien pide sacar mas de lo que hay se entera con una excepcion tipada.
 */
export class StockError extends DomainError {}

export class InsufficientStockError extends StockError {}
