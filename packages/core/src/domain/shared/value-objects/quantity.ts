import { InvalidQuantityError } from '../errors/quantity-errors.js';
import { isNonNegativeInteger } from '../rules/number.js';

/**
 * Cantidad de unidades de un articulo.
 *
 * Objeto de valor inmutable: compara por valor, se congela al construirse y nunca es negativa ni
 * fraccionaria. La usan `Stock` y `Movement`, por eso vive en shared y no dentro de una entidad.
 */
export class Quantity {
  readonly value: number;

  constructor(value: number) {
    if (!isNonNegativeInteger(value)) {
      throw new InvalidQuantityError('quantity must be a non-negative safe integer');
    }

    this.value = value;
    Object.freeze(this);
  }

  get isZero(): boolean {
    return this.value === 0;
  }

  add(other: Quantity): Quantity {
    return new Quantity(this.value + other.value);
  }

  /** Restar de mas es un error de cantidad: que la existencia alcance o no lo decide el stock. */
  subtract(other: Quantity): Quantity {
    return new Quantity(this.value - other.value);
  }

  equals(other: Quantity): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return String(this.value);
  }
}
