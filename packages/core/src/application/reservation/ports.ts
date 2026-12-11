import type {
  Reservation,
  ReservationId,
  ReservationStatus,
} from '../../domain/reservation/index.js';
import type { StockPair } from '../stock/index.js';

/**
 * Que estados comprometen existencia.
 *
 * Por defecto solo `active`. Quien muestra disponible puede pedir tambien las `expired`: una reserva
 * vencida sigue apartando mercaderia hasta que alguien la libere, y hay quien quiere ver el descuento.
 * El instante no viaja aca porque el dominio no lee reloj: quien barre las vencidas ya movio el estado.
 */
export interface ReservationReadOptions {
  readonly includeExpired?: boolean;
}

/**
 * Lectura de reservas, sin ninguna forma de escribir.
 *
 * `findActiveFor` lee varios pares articulo + almacen en una sola llamada porque el alta de una
 * reserva solo pregunta por lo que compromete su propio par, pero quien consume o quien calcula la
 * disponible de varios pares no paga un viaje por cada uno. `findByReference` es la lectura por la
 * referencia opaca que puso quien reservo, la unica forma de agrupar reservas que el core conoce.
 */
export interface ReservationReader {
  findById(id: ReservationId): Promise<Reservation | null>;

  /**
   * Las reservas **activas** de esos pares, de cualquier lote, ubicacion y referencia, sin orden
   * garantizado: las consumidas y las liberadas ya no comprometen existencia. Con `includeExpired`
   * entran tambien las vencidas.
   */
  findActiveFor(
    pairs: readonly StockPair[],
    options?: ReservationReadOptions,
  ): Promise<readonly Reservation[]>;

  /** Todas las reservas de esa referencia, en cualquier estado, sin orden garantizado. */
  findByReference(reference: string): Promise<readonly Reservation[]>;
}

/** `idTaken` trae la guardada: el conflicto de identidad no es un error. */
export type ReservationInsertion =
  | { readonly status: 'inserted' }
  | { readonly status: 'idTaken'; readonly reservation: Reservation };

/**
 * Escritura sin lectura previa.
 *
 * `insert` no pisa: la reserva guardada es una decision que ya se tomo. `updateStatus` responde si
 * habia una reserva con ese id —no si cambio algo—, porque la transicion ya la valido el agregado
 * antes de pedir la escritura.
 */
export interface ReservationWriter {
  insert(reservation: Reservation): Promise<ReservationInsertion>;
  updateStatus(id: ReservationId, status: ReservationStatus): Promise<boolean>;
}
