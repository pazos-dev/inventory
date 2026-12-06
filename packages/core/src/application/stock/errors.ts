import type { MovementId } from '../../domain/movement/index.js';
import type { StockError } from '../../domain/stock/index.js';
import { ApplicationError } from '../shared/errors/application-error.js';

/**
 * La reconstruccion no pudo aplicar el historial.
 *
 * La existencia es la proyeccion del historial: si un movimiento saca mas de lo que el historial
 * acumulo hasta ahi, los datos estan corruptos. No se tapa ni se recorta el saldo; el error lleva
 * el movimiento que rompio la historia y conserva como causa el error de dominio original.
 */
export class StockRebuildError extends ApplicationError {
  readonly movementId: MovementId;
  // `override` porque `Error` ya declara `cause`: aca lleva el error de dominio que se conserva.
  override readonly cause: StockError;

  private constructor(
    message: string,
    name: string,
    movementId: MovementId,
    cause: StockError,
  ) {
    super(message, name);
    this.movementId = movementId;
    this.cause = cause;
  }

  static inconsistentHistory(movementId: MovementId, cause: StockError): StockRebuildError {
    return new StockRebuildError(
      `the movement ${movementId.value} does not have the stock to cover it: ${cause.message}`,
      'InconsistentStockHistoryError',
      movementId,
      cause,
    );
  }
}
