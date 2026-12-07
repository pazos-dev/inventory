import { ReservationId, type Reservation } from '../../domain/reservation/index.js';
import { ReservationRules } from '../../domain/reservation/rules.js';
import type { ReservationReader } from './ports.js';

export class ReservationQueries {
  private constructor() {}

  /** La ausencia es una respuesta; una identidad invalida falla como error de dominio. */
  static async get(reader: ReservationReader, id: string): Promise<Reservation | null> {
    return reader.findById(new ReservationId(id));
  }

  /**
   * Todas las reservas de una referencia, en cualquier estado.
   *
   * La referencia se lee con la misma regla del alta —recortada y no vacia—: buscar `'  SALE-9  '`
   * es buscar `'SALE-9'`, y un texto en blanco no es una referencia que pueda existir.
   */
  static async listByReference(
    reader: ReservationReader,
    reference: string,
  ): Promise<readonly Reservation[]> {
    return reader.findByReference(ReservationRules.reference(reference));
  }
}
