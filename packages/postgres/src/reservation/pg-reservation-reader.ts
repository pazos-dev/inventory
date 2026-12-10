import type {
  ReservationId,
  ReservationReader,
  ReservationReadOptions,
  ReservationStatus,
  StockPair,
} from '@pazos-dev/inventory-core';
import { Reservation } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

/** Fila de `reservation`: las columnas se nombran una por una y el estado viaja como texto. */
type ReservationRow = {
  id: string;
  article_id: string;
  warehouse_id: string;
  lot_id: string | null;
  location_id: string | null;
  quantity: number;
  status: string;
  reference: string;
  expires_at: Date | null;
};

const SELECT_RESERVATION =
  'select id, article_id, warehouse_id, lot_id, location_id, quantity, status, reference, expires_at from reservation';

/** Rehidrata la reserva con el constructor y el estado guardado, sin validar transiciones. */
function toReservation(row: ReservationRow): Reservation {
  return new Reservation(
    {
      id: row.id,
      articleId: row.article_id,
      warehouseId: row.warehouse_id,
      lotId: row.lot_id,
      locationId: row.location_id,
      quantity: row.quantity,
      reference: row.reference,
      expiresAt: row.expires_at,
    },
    // El check de `reservation.status` en schema.sql es el mismo vocabulario cerrado del dominio,
    // asi que la columna no puede traer un estado que la entidad rechace.
    row.status as ReservationStatus,
  );
}

/** Lectura de reservas por id, por par activo y por referencia. */
export class PgReservationReader implements ReservationReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: ReservationId): Promise<Reservation | null> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<ReservationRow>(
      `${SELECT_RESERVATION} where company_id = $1 and id = $2`,
      [company.value, id.value],
    );
    const row = rows[0];

    return row === undefined ? null : toReservation(row);
  }

  async findActiveFor(
    pairs: readonly StockPair[],
    options?: ReservationReadOptions,
  ): Promise<readonly Reservation[]> {
    if (pairs.length === 0) {
      return [];
    }

    // Los estados finales no comprometen existencia, y el par se cruza por lote, ubicacion y
    // referencia: sumar lo comprometido es cosa de quien pregunta. La vencida cuenta solo si la
    // piden: sigue apartando mercaderia hasta que alguien la libere.
    const company = this.#session.requireCompany();
    const statuses = options?.includeExpired === true ? ['active', 'expired'] : ['active'];

    const { rows } = await this.#session.query<ReservationRow>(
      `${SELECT_RESERVATION}
        where company_id = $1
          and status = any($4::text[])
          and exists (
            select 1
            from unnest($2::text[], $3::text[]) as asked (article_id, warehouse_id)
            where asked.article_id = reservation.article_id
              and asked.warehouse_id = reservation.warehouse_id
          )`,
      [
        company.value,
        pairs.map((pair) => pair.articleId.value),
        pairs.map((pair) => pair.warehouseId.value),
        statuses,
      ],
    );

    return rows.map(toReservation);
  }

  async findByReference(reference: string): Promise<readonly Reservation[]> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<ReservationRow>(
      `${SELECT_RESERVATION} where company_id = $1 and reference = $2`,
      [company.value, reference],
    );

    return rows.map(toReservation);
  }
}
