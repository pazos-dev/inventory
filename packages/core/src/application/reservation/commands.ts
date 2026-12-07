import {
  Reservation,
  ReservationId,
  type CreateReservationDto,
  type ReservationStatus,
} from '../../domain/reservation/index.js';
import type { Stock } from '../../domain/stock/index.js';
import type { StockPair, StockReader } from '../stock/index.js';
import { InsufficientAvailableStockError } from './errors.js';
import type { ReservationReader, ReservationWriter } from './ports.js';

/** Existencia fisica del par: la reserva no distingue lote ni ubicacion, asi que suma todas. */
function physicalOf(stocks: readonly Stock[]): number {
  return stocks.reduce((total, stock) => total + stock.quantity.value, 0);
}

/** Lo ya comprometido por las reservas activas del par, de cualquier referencia. */
function reservedOf(reservations: readonly Reservation[]): number {
  return reservations.reduce((total, reservation) => total + reservation.quantity.value, 0);
}

export class ReservationCommands {
  private constructor() {}

  /**
   * Reserva existencia del par articulo + almacen y devuelve la reserva guardada.
   *
   * La disponible se calcula aca y no en el dominio: es la existencia fisica del par menos lo que
   * las reservas activas ya comprometieron, y las dos cosas se leen por puertos. Se leen una sola
   * vez cada una —`findByPairs` y `findActiveFor`—, primero la fisica y despues lo reservado, y la
   * escritura ocurre recien cuando la cantidad entra en la disponible.
   */
  static async reserve(
    stocks: StockReader,
    reservations: ReservationReader,
    writer: ReservationWriter,
    dto: CreateReservationDto,
  ): Promise<Reservation> {
    // Construir primero valida ids, cantidad, referencia y vencimiento: un DTO invalido no llega a un puerto.
    const reservation = new Reservation(dto);
    const pair: StockPair = {
      articleId: reservation.articleId,
      warehouseId: reservation.warehouseId,
    };

    // Reintento del mismo alta: la respuesta es la reserva que ya existe. Medir la disponible aca
    // volveria a contar esta misma reserva y el reintento de una operacion exitosa fallaria.
    const stored = await reservations.findById(reservation.id);
    if (stored !== null) {
      return stored;
    }

    const physical = physicalOf(await stocks.findByPairs([pair]));
    const reserved = reservedOf(await reservations.findActiveFor([pair]));
    const available = physical - reserved;

    if (reservation.quantity.value > available) {
      throw InsufficientAvailableStockError.exceeds(pair, available, reservation.quantity.value);
    }

    const insertion = await writer.insert(reservation);

    // Repetir el alta no es un hecho nuevo: la reserva que existe es la que ya estaba guardada.
    return insertion.status === 'idTaken' ? insertion.reservation : reservation;
  }

  /** Libera una reserva activa. Responde si habia una reserva con ese id. */
  static async release(
    reservations: ReservationReader,
    writer: ReservationWriter,
    id: string,
  ): Promise<boolean> {
    return ReservationCommands.moveTo(reservations, writer, id, 'released');
  }

  /** Consume una reserva activa: la existencia comprometida pasa a ser salida. */
  static async consume(
    reservations: ReservationReader,
    writer: ReservationWriter,
    id: string,
  ): Promise<boolean> {
    return ReservationCommands.moveTo(reservations, writer, id, 'consumed');
  }

  /**
   * Lee la reserva, la mueve con la regla del agregado y pide la escritura.
   *
   * La ausencia es una respuesta —`false`: no hubo fila que actualizar— y la transicion invalida
   * falla como error de dominio antes de escribir: una reserva liberada no se consume.
   */
  private static async moveTo(
    reservations: ReservationReader,
    writer: ReservationWriter,
    id: string,
    status: ReservationStatus,
  ): Promise<boolean> {
    const reservation = await reservations.findById(new ReservationId(id));

    if (reservation === null) {
      return false;
    }

    // Reintento de una operacion ya hecha: el estado pedido es la respuesta, no un error. La regla
    // del agregado sigue decidiendo cuando el estado es otro.
    if (reservation.status === status) {
      return true;
    }

    const moved = reservation.withStatus(status);

    return writer.updateStatus(moved.id, moved.status);
  }
}
