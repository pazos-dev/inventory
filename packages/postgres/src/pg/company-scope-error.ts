import { ApplicationError } from '@pazos-dev/inventory-core';

/**
 * Raiz de los errores del alcance de una conexion.
 *
 * La empresa es el alcance de la instancia, no un dato del pedido, asi que las dos formas de
 * romperlo son un error propio: pedir una fila sin empresa —que no tendria duena— y pedirle a una
 * conexion acotada que trabaje para otra. Es del catalogo y no un `Error` plano para que quien atrapa
 * `ApplicationError` clasifique el fallo sin conocer esta clase.
 */
export class CompanyScopeError extends ApplicationError {
  /** Una fila sin empresa no es de nadie: ni se lee ni se escribe. */
  static required(
    message = 'this connection has no company scope: a row written here would belong to nobody',
  ): CompanyScopeError {
    return new CompanyScopeError(message, 'CompanyScopeRequiredError');
  }

  /**
   * Una conexion acotada a una empresa no puede abrir una transaccion para otra.
   *
   * Sola la instancia de sistema —la que no tiene empresa— puede acotar una transaccion a una, que es
   * como la reconstruccion global recorre las que hay. Si una acotada pudiera, el alcance dejaria de
   * ser algo que se entrega al armar el motor y volveria a ser un dato que se declara en cualquier
   * llamada.
   */
  static cannotBeRescoped(open: string | null, asked: string, nested = false): CompanyScopeError {
    const scope = open ?? 'the whole system';

    // Dos casos, dos mensajes: una transaccion anidada conserva el que ya tenia, y una conexion
    // acotada que intenta trabajar para otra empresa —el caso que suma este cambio— dice el suyo.
    return new CompanyScopeError(
      nested
        ? `this transaction is scoped to ${scope}: a nested one cannot be scoped to ${asked}`
        : `this connection is scoped to ${scope}: it cannot work for ${asked}`,
      'CompanyScopeChangeError',
    );
  }
}
