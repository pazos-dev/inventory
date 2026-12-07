import type {
  Reservation,
  ReservationId,
  ReservationStatus,
} from '../../domain/reservation/index.js';
import type { StockPair } from '../stock/index.js';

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
   * Solo las reservas **activas** de esos pares, de cualquier lote, ubicacion y referencia, sin
   * orden garantizado: las consumidas, liberadas y vencidas ya no comprometen existencia.
   */
  findActiveFor(pairs: readonly StockPair[]): Promise<readonly Reservation[]>;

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
