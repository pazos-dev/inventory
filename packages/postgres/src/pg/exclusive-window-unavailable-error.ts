import { ApplicationError } from '@pazos-dev/inventory-core';

/**
 * El bloqueo de la ventana exclusiva se toma antes de la primera lectura: en `repeatable read` la foto
 * se fija en el primer statement que lee, asi que una ventana que se pide adentro de una transaccion
 * que ya leyo llega tarde y no cierra nada. Fingir que se aplico es peor que fallar, porque la
 * reconstruccion creeria reescribir una proyeccion que nadie puede mover.
 *
 * Es del catalogo y no un `Error` plano: quien atrapa `ApplicationError` clasifica el fallo sin
 * conocer esta clase.
 */
export class ExclusiveWindowUnavailableError extends ApplicationError {
  constructor() {
    super(
      'an exclusive unit of work cannot join a transaction that did not open as exclusive',
      'ExclusiveWindowUnavailableError',
    );
  }
}
