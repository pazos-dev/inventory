import { ApplicationError } from '@pazos-dev/inventory-core';

/**
 * La instancia acotada se armo con un rol que alcanza todas las filas: el dueno de las tablas, un
 * superusuario o un rol con `bypassrls`.
 *
 * `schema/07-row-level-security.sql` usa `enable` y no `force`, asi que el dueno no esta sujeto a las
 * politicas. Es a proposito —es como la reconstruccion global enumera empresas— pero una instancia
 * acotada armada con ese rol pierde la segunda capa **en silencio**: los filtros por empresa de cada
 * consulta siguen funcionando, nada falla y nada se ve raro hasta que una consulta olvida el filtro.
 *
 * Se comprueba en la primera transaccion acotada de la instancia y se corta antes de hacer trabajo.
 */
export class ApplicationRoleReachesAllError extends ApplicationError {
  constructor(
    message = 'this engine is scoped to a company but its connection role reaches every row —the ' +
      'owner of the tables, a superuser or a role with bypassrls—, so the row level policies do not ' +
      'apply: connect with a non-owner role that has select/insert/update/delete on the six tables ' +
      "and usage on their sequences, or arm the engine with applicationRole: 'not-checked' where " +
      'the policies are not expected to apply',
  ) {
    super(message, 'ApplicationRoleReachesAllError');
  }
}
