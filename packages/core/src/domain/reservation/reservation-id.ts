import { TextRules } from '../shared/rules/text.js';
import { ReservationError } from './errors.js';

/** Identidad de la reserva: dos identificadores con el mismo texto son la misma reserva. */
export class ReservationId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw ReservationError.invalidId();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: ReservationId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
