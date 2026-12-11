import type { MovementId } from '../../domain/movement/index.js';
import type { StockError } from '../../domain/stock/index.js';
import { ApplicationError } from '../shared/errors/application-error.js';
import type { StockKey } from './ports.js';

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

/**
 * La version que trae una escritura no continua la que esta guardada.
 *
 * El invariante es del puerto y no del dominio: quien escribe tiene que haber leido la fila, y la
 * fila tiene que seguir como la dejo esa lectura. La ausencia de fila cuenta como la version `0`, asi
 * que la primera escritura de una identidad lleva `1`. Rechaza el lote entero —nunca una parte— y
 * lleva la clave y las dos versiones, que es lo que hace falta para distinguir una escritura vieja de
 * una identidad que todavia no existe.
 */
export class StockVersionConflictError extends ApplicationError {
  readonly key: StockKey;
  readonly version: number;
  /** La version de la fila guardada; `null` cuando la clave todavia no tiene fila. */
  readonly storedVersion: number | null;

  private constructor(
    message: string,
    key: StockKey,
    version: number,
    storedVersion: number | null,
  ) {
    super(message, 'StockVersionConflictError');
    this.key = key;
    this.version = version;
    this.storedVersion = storedVersion;
  }

  static stale(key: StockKey, version: number, storedVersion: number): StockVersionConflictError {
    return new StockVersionConflictError(
      `the stock ${describeKey(key)} is stored at version ${storedVersion} and the write carries ` +
        `${version}: a write has to carry the stored version plus one`,
      key,
      version,
      storedVersion,
    );
  }

  static withoutRow(key: StockKey, version: number): StockVersionConflictError {
    return new StockVersionConflictError(
      `there is no stock ${describeKey(key)} and the write carries version ${version}: ` +
        'the first write carries one, because the absence counts as zero',
      key,
      version,
      null,
    );
  }
}

function describeKey(key: StockKey): string {
  return (
    `for article ${key.articleId.value}, warehouse ${key.warehouseId.value}, ` +
    `lot ${key.lotId?.value ?? 'none'} and location ${key.locationId?.value ?? 'none'}`
  );
}
