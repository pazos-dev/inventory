import { isNonEmptyText, normalizeText } from '../../shared/rules/text.js';
import { InvalidWarehouseIdError } from '../errors.js';

/** Identidad del almacen: dos identificadores con el mismo texto son el mismo almacen. */
export class WarehouseId {
  readonly value: string;

  constructor(value: string) {
    if (!isNonEmptyText(value)) {
      throw new InvalidWarehouseIdError('warehouse id must be a non-empty string');
    }

    this.value = normalizeText(value);
    Object.freeze(this);
  }

  equals(other: WarehouseId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
