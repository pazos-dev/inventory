import type { LocationId } from '../location/index.js';
import { DateRules } from '../shared/rules/date.js';
import { NumberRules } from '../shared/rules/number.js';
import { TextRules } from '../shared/rules/text.js';
import { Quantity } from '../shared/value-objects/quantity.js';
import { StockRules } from '../stock/rules.js';
import type { LotId } from '../stock/value-objects/lot-id.js';
import { ReservationError } from './errors.js';
import { RESERVATION_STATUSES, RESERVATION_TRANSITIONS, type ReservationStatus } from './status.js';

/** Reglas de la reserva: cantidad, vencimiento, referencia y transiciones de estado. */
export class ReservationRules {
  private constructor() {}

  /** Reservar es comprometer unidades: cero o menos no reserva nada. */
  static quantity(value: number): Quantity {
    if (!NumberRules.isPositiveInteger(value)) {
      throw ReservationError.invalidQuantity();
    }

    return new Quantity(value);
  }

  /** Vencimiento opcional: `null` es "no vence" y una fecha que no es fecha no es un vencimiento. */
  static expiresAtOrNull(value: Date | null | undefined): Date | null {
    if (value === null || value === undefined) {
      return null;
    }

    if (!DateRules.isValidDate(value)) {
      throw ReservationError.invalidExpiresAt();
    }

    return value;
  }

  /**
   * Referencia opaca que aporta quien reserva: una venta, una orden de trabajo.
   *
   * Obligatoria porque es lo unico que dice por que se comprometio la existencia; el core la
   * recorta y no la interpreta ni la usa para decidir nada.
   */
  static reference(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw ReservationError.invalidReference();
    }

    return TextRules.normalizeText(value);
  }

  /** Lote presente o ausente: `null` es "cualquier lote", que se decide al consumir. */
  static lotOrNull(value: string | null | undefined): LotId | null {
    return StockRules.lotOrNull(value);
  }

  /** Ubicacion presente o ausente: `null` es "cualquier ubicacion", igual que el lote. */
  static locationOrNull(value: string | null | undefined): LocationId | null {
    return StockRules.locationOrNull(value);
  }

  /** Estado guardado: un texto fuera del vocabulario no es una reserva en un estado conocido. */
  static status(value: string): ReservationStatus {
    const known = RESERVATION_STATUSES.find((status) => status === value);

    if (known === undefined) {
      throw ReservationError.invalidStatus();
    }

    return known;
  }

  /** La transicion la decide el dato: si el par de estados no esta permitido, la reserva falla. */
  static assertTransition(from: ReservationStatus, to: ReservationStatus): void {
    if (!RESERVATION_TRANSITIONS[from].includes(to)) {
      throw ReservationError.invalidTransition(from, to);
    }
  }
}
