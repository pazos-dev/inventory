import type {
  Reservation,
  ReservationId,
  ReservationInsertion,
  ReservationStatus,
  ReservationWriter,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { PgReservationReader } from './pg-reservation-reader.js';

/**
 * Escritura de reservas.
 *
 * La idempotencia la decide el constraint de la clave primaria, no una lectura previa: dos altas
 * del mismo id no pueden pasar las dos, ni siquiera si llegan a la vez.
 */
export class PgReservationWriter implements ReservationWriter {
  readonly #session: PgSession;
  readonly #reader: PgReservationReader;

  constructor(session: PgSession) {
    this.#session = session;
    this.#reader = new PgReservationReader(session);
  }

  async insert(reservation: Reservation): Promise<ReservationInsertion> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<{ id: string }>(
      `insert into reservation (company_id, id, article_id, warehouse_id, lot_id, location_id, quantity, status, reference, expires_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        on conflict (company_id, id) do nothing
        returning id`,
      [
        company.value,
        reservation.id.value,
        reservation.articleId.value,
        reservation.warehouseId.value,
        reservation.lotId?.value ?? null,
        reservation.locationId?.value ?? null,
        reservation.quantity.value,
        reservation.status,
        reservation.reference,
        reservation.expiresAt,
      ],
    );

    if (rows.length > 0) {
      return { status: 'inserted' };
    }

    // El choque de identidad no es un error: la reserva que ya estaba es la respuesta. Se lee
    // despues del choque, nunca antes de escribir.
    const stored = await this.#reader.findById(reservation.id);

    if (stored === null) {
      throw new Error(
        `the reservation ${reservation.id.value} was taken and then removed by another transaction`,
      );
    }

    return { status: 'idTaken', reservation: stored };
  }

  async updateStatus(id: ReservationId, status: ReservationStatus): Promise<boolean> {
    const company = this.#session.requireCompany();

    const { rowCount } = await this.#session.query(
      'update reservation set status = $3 where company_id = $1 and id = $2',
      [company.value, id.value, status],
    );

    // `rowCount` cuenta las filas encontradas, no las cambiadas: el estado que ya era el pedido
    // responde `true` igual, porque el id existia.
    return rowCount !== null && rowCount > 0;
  }
}
