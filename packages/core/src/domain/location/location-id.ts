import { TextRules } from '../shared/rules/text.js';
import { LocationError } from './errors.js';

/** Identidad de la ubicacion: dos identificadores con el mismo texto son la misma ubicacion. */
export class LocationId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw LocationError.invalidId();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: LocationId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
