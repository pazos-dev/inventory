import type { LocationId } from '../location/index.js';
import { ArticleId } from '../shared/index.js';
import type { Quantity } from '../shared/value-objects/quantity.js';
import type { LotId } from '../stock/index.js';
import { WarehouseId } from '../warehouse/index.js';
import type { CreateReservationDto } from './dto.js';
import { ReservationId } from './reservation-id.js';
import { ReservationRules } from './rules.js';
import { RESERVATION_INITIAL_STATUS, type ReservationStatus } from './status.js';

/**
 * Reserva: existencia comprometida para un articulo en un almacen, todavia no consumida.
 *
 * Entidad: tiene identidad propia y su estado cuenta una historia que no vuelve atras. Se reserva
 * para un par articulo + almacen, porque es ahi donde se cuenta la existencia; el lote y la
 * ubicacion son opcionales y `null` significa "cualquiera", porque cual se toma es una decision del
 * consumo y no de la reserva.
 *
 * El constructor solo asigna: cada dato pasa por su regla. Nace activa y solo sale de `active` por
 * `withStatus`, que devuelve una reserva nueva y rechaza cualquier transicion que no este permitida.
 * El estado guardado se rehidrata por el segundo parametro, que no valida transiciones: leer una
 * reserva consumida no es moverla.
 *
 * El vencimiento es dato, no reloj: el core no pregunta que hora es. `isExpiredAt(now)` responde si
 * la fecha ya llego —el vencimiento es el limite, asi que justo en `expiresAt` ya vencio— y quien
 * barre las vencidas decide cuando preguntar.
 *
 * La referencia es opaca: una venta, una orden de trabajo. Se guarda recortada y no se interpreta.
 */
export class Reservation {
  readonly id: ReservationId;
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
  readonly locationId: LocationId | null;
  readonly quantity: Quantity;
  readonly status: ReservationStatus;
  readonly reference: string;
  readonly expiresAt: Date | null;

  constructor(dto: CreateReservationDto, status: ReservationStatus = RESERVATION_INITIAL_STATUS) {
    this.id = new ReservationId(dto.id);
    this.articleId = new ArticleId(dto.articleId);
    this.warehouseId = new WarehouseId(dto.warehouseId);
    this.lotId = ReservationRules.lotOrNull(dto.lotId);
    this.locationId = ReservationRules.locationOrNull(dto.locationId);
    this.quantity = ReservationRules.quantity(dto.quantity);
    this.reference = ReservationRules.reference(dto.reference);
    this.expiresAt = ReservationRules.expiresAtOrNull(dto.expiresAt);
    this.status = ReservationRules.status(status);
    Object.freeze(this);
  }

  /** Cambia de estado sin mutar: devuelve una reserva nueva o falla si la transicion no existe. */
  withStatus(status: ReservationStatus): Reservation {
    ReservationRules.assertTransition(this.status, status);

    return new Reservation(
      {
        id: this.id.value,
        articleId: this.articleId.value,
        warehouseId: this.warehouseId.value,
        lotId: this.lotId?.value ?? null,
        locationId: this.locationId?.value ?? null,
        quantity: this.quantity.value,
        reference: this.reference,
        expiresAt: this.expiresAt,
      },
      status,
    );
  }

  /** Igualdad por identidad: la cantidad y el estado cambian, la identidad no. */
  equals(other: Reservation): boolean {
    return this.id.equals(other.id);
  }

  /** El vencimiento es el limite: en la fecha exacta la reserva ya vencio. */
  isExpiredAt(now: Date): boolean {
    return this.expiresAt !== null && now.getTime() >= this.expiresAt.getTime();
  }
}
