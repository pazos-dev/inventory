import { TextRules } from '../../shared/rules/text.js';
import { WarehouseError } from '../errors.js';

/** Identidad del almacen: dos identificadores con el mismo texto son el mismo almacen. */
export class WarehouseId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw WarehouseError.invalidId();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: WarehouseId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
