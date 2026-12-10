import { ApplicationError } from '@pazos-dev/inventory-core';

/**
 * La reconstruccion global se apoya en una conexion que las politicas de la base no alcanzan: el dueno
 * de las tablas o un rol con `bypassrls`.
 *
 * Con una conexion sujeta a RLS y sin empresa, la enumeracion de empresas devuelve cero filas y la
 * reconstruccion no haria nada —sin error y sin dejar rastro—, que es indistinguible de una base vacia.
 * Por eso se corta antes y con un error propio.
 */
export class MaintenanceConnectionRequiredError extends ApplicationError {
  constructor(
    message = 'the global rebuild needs a connection the row level policies do not reach —the owner ' +
      'of the tables, or a role with bypassrls—: with this one the enumeration sees no company and ' +
      'the rebuild would do nothing, in silence',
  ) {
    super(message, 'MaintenanceConnectionRequiredError');
  }
}
