import type { UnitOfWork, UnitOfWorkRequest } from '@pazos-dev/inventory-core';

import type { PgSession } from './session.js';

/**
 * Las tablas que una reescritura de la proyeccion lee y reemplaza. Se bloquean antes de la primera
 * lectura: en `repeatable read` la foto se fija en el primer statement que lee, asi que bloquear
 * despues deja entrar un movimiento que la proyeccion no va a contar.
 *
 * `movement` va primero porque es el orden en que el registro toma sus bloqueos —inserta el hecho y
 * despues toca la existencia—: al reves, un registro en curso se queda esperando la existencia
 * mientras la ventana espera el historial, y Postgres resuelve el abrazo mortal matando uno de los dos.
 */
const EXCLUSIVE_WINDOW = 'lock table movement, stock in access exclusive mode';

/**
 * La transaccion del adaptador: una conexion, un `begin`, y el trabajo adentro.
 *
 * `exclusive` se traduce en un bloqueo de las tablas del historial y su proyeccion tomado dentro de la
 * transaccion y antes del trabajo. No alcanza con el snapshot: que la lectura sea de un instante no
 * impide que otro commitee, y ese movimiento queda en el historial pero no en la proyeccion que se
 * escribe. Sin el bloqueo, ademas, el `delete` de la reescritura choca con la fila que el otro toco y
 * Postgres aborta la ventana entera con `40001`.
 *
 * El bloqueo es de la base, no del proceso: frena a cualquier conexion, que es lo que una ventana
 * exclusiva tiene que significar.
 */
export class PgUnitOfWork implements UnitOfWork {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  run<T>(work: () => Promise<T>, request?: UnitOfWorkRequest): Promise<T> {
    const exclusive = request?.exclusive === true;

    return this.#session.transaction(
      request?.isolation,
      async () => {
        if (exclusive) {
          await this.#session.query(EXCLUSIVE_WINDOW);
        }

        return work();
      },
      exclusive,
    );
  }
}
