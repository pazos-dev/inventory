import { TextRules } from '../../shared/rules/text.js';
import { MovementError } from '../errors.js';

/** Identidad del movimiento: cada entrada del historial es un hecho distinto e irrepetible. */
export class MovementId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw MovementError.invalidId();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: MovementId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
