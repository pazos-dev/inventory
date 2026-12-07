import type { Movement, MovementInsertion, MovementWriter } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { PgMovementReader } from './pg-movement-reader.js';

/** Lo unico que hace falta saber del insert: si devolvio la fila es porque la escribio. */
type InsertedRow = { readonly id: string };

const INSERT = `insert into movement (id, article_id, reason, reference, origin_warehouse_id,
  origin_lot_id, origin_location_id, destination_warehouse_id, destination_lot_id,
  destination_location_id, quantity, occurred_at)
values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
on conflict (id) do nothing
returning id`;

/**
 * Escritor del historial de movimientos.
 *
 * La repeticion la resuelve el indice unico de `id`, nunca una lectura previa: entre la lectura y el
 * insert cabe otro registrador del mismo hecho. El movimiento que vuelve en `alreadyRecorded` se lee
 * con la misma consulta del lector, para que sea exactamente el guardado.
 */
export class PgMovementWriter implements MovementWriter {
  readonly #session: PgSession;
  readonly #movements: PgMovementReader;

  constructor(session: PgSession) {
    this.#session = session;
    this.#movements = new PgMovementReader(session);
  }

  async insert(movement: Movement): Promise<MovementInsertion> {
    for (;;) {
      const { rows } = await this.#session.query<InsertedRow>(INSERT, [
        movement.id.value,
        movement.articleId.value,
        movement.reason,
        movement.reference,
        movement.origin?.value ?? null,
        lotOf(movement, 'out'),
        movement.originLocation?.value ?? null,
        movement.destination?.value ?? null,
        lotOf(movement, 'in'),
        movement.destinationLocation?.value ?? null,
        movement.quantity.value,
        // `occurred_at` es `timestamptz`: el instante viaja en UTC para que la zona del proceso que
        // escribe no lo mueva, y vuelve como `Date` con el mismo instante.
        movement.occurredAt.toISOString(),
      ]);

      if (rows.length > 0) {
        return { status: 'inserted' };
      }

      const stored = await this.#movements.findById(movement.id);

      // Un conflicto sin fila guardada es el de una transaccion que se deshizo: el hecho sigue sin
      // registrar, asi que la insercion vuelve a ser de este llamado.
      if (stored !== null) {
        return { status: 'alreadyRecorded', movement: stored };
      }
    }
  }
}

/**
 * El lote de un lado del movimiento.
 *
 * La entidad no lo guarda como campo propio: los efectos son la unica via por la que declara el lote
 * de cada almacen que toca, y por direccion hay a lo sumo uno.
 */
function lotOf(movement: Movement, direction: 'in' | 'out'): string | null {
  const effect = movement.effects.find((each) => each.direction === direction);

  return effect?.lotId?.value ?? null;
}
