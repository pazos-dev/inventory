import { ApplicationError } from '@pazos-dev/inventory-core';

/**
 * Una transaccion abierta no puede cambiar de nivel de aislamiento: pedir `snapshot` adentro de una
 * transaccion que no lo es devolveria una foto que no existe. Fingir que se aplico es peor que
 * fallar, porque la reconstruccion creeria leer un historial quieto.
 *
 * Es del catalogo y no un `Error` plano: quien atrapa `ApplicationError` clasifica el fallo sin
 * conocer esta clase.
 */
export class SnapshotUnavailableError extends ApplicationError {
  constructor() {
    super(
      'a snapshot unit of work cannot join a transaction that did not open as snapshot',
      'SnapshotUnavailableError',
    );
  }
}
