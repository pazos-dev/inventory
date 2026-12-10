import type { CompanyId, UnitOfWork, UnitOfWorkRequest } from '@pazos-dev/inventory-core';

import type { PgSession } from './session.js';

/**
 * Las tablas que una reescritura de la proyeccion lee y reemplaza, para la ventana de sistema. Se
 * bloquean antes de la primera lectura: en `repeatable read` la foto se fija en el primer statement
 * que lee, asi que bloquear despues deja entrar un movimiento que la proyeccion no va a contar.
 *
 * `movement` va primero porque es el orden en que el registro toma sus bloqueos —inserta el hecho y
 * despues toca la existencia—: al reves, un registro en curso se queda esperando la existencia
 * mientras la ventana espera el historial, y Postgres resuelve el abrazo mortal matando uno de los dos.
 *
 * Es el bloqueo de la ventana de sistema, que reescribe todas las empresas: ahi no hay ninguna a la que
 * dejar afuera. La ventana de una empresa no lo usa —bloquear las tablas frenaria a las demas, que no
 * tienen nada que ver con esa reconstruccion— y coordina con un bloqueo de asesoramiento de su empresa.
 */
const SYSTEM_WINDOW = 'lock table movement, stock in access exclusive mode';

/**
 * La transaccion del adaptador: una conexion, un `begin`, y el trabajo adentro.
 *
 * `exclusive` se traduce en una ventana tomada dentro de la transaccion y antes del trabajo. No
 * alcanza con el snapshot: que la lectura sea de un instante no impide que otro commitee, y ese
 * movimiento queda en el historial pero no en la proyeccion que se escribe. Sin la ventana, ademas,
 * el `delete` de la reescritura choca con la fila que el otro toco y Postgres aborta la ventana entera
 * con `40001`.
 *
 * La ventana es de la empresa de la instancia, o de la que se le pase al armarla: una sesion de
 * sistema abre una transaccion acotada a una empresa para reconstruirla con su alcance, y la ventana
 * la toma la sesion antes del `begin`. Sin empresa —la ventana de sistema— son las tablas del historial
 * y su proyeccion, que es lo que una reconstruccion global necesita: ahi no hay empresa a la que
 * acotar, y ninguna escritura puede quedar en el medio de la reescritura.
 *
 * El bloqueo es de la base, no del proceso: frena a cualquier conexion, que es lo que una ventana
 * exclusiva tiene que significar.
 */
export class PgUnitOfWork implements UnitOfWork {
  readonly #session: PgSession;
  readonly #company: CompanyId | undefined;

  constructor(session: PgSession, company?: CompanyId) {
    this.#session = session;
    this.#company = company;
  }

  run<T>(work: () => Promise<T>, request?: UnitOfWorkRequest): Promise<T> {
    const exclusive = request?.exclusive === true;

    return this.#session.transaction(
      request?.isolation,
      async () => {
        // La ventana de una empresa ya la tomo la sesion antes de abrir la transaccion; la de sistema
        // es este `lock table`, adentro y antes del trabajo.
        if (exclusive && this.#session.company === null) {
          await this.#session.query(SYSTEM_WINDOW);
        }

        return work();
      },
      exclusive,
      this.#company,
    );
  }
}
