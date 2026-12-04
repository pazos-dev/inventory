import { Quantity } from '../shared/value-objects/quantity.js';
import { DateRules } from '../shared/rules/date.js';
import { NumberRules } from '../shared/rules/number.js';
import { Stock } from '../stock/index.js';
import { WarehouseId } from '../warehouse/index.js';
import { MovementError } from './errors.js';

/**
 * Reglas del movimiento.
 *
 * La clase no se declara: se deduce de los almacenes. Solo destino es una entrada, solo origen es
 * una salida y los dos son un traslado; sin ninguno no hay movimiento.
 */
export class MovementRules {
  private constructor() {}

  static readonly KINDS = ['inbound', 'outbound', 'transfer'] as const;

  /** Almacen presente o ausente: un identificador vacio falla como identificador invalido. */
  static warehouseOrNull(value: string | null | undefined): WarehouseId | null {
    return value === null || value === undefined ? null : new WarehouseId(value);
  }

  /** La cantidad siempre es positiva: el sentido ya lo dicen los almacenes. */
  static quantity(value: number): Quantity {
    if (!NumberRules.isPositiveInteger(value)) {
      throw MovementError.invalidQuantity();
    }

    return new Quantity(value);
  }

  /** La fecha del negocio la aporta quien registra el hecho; el dominio no lee el reloj. */
  static occurredAt(value: Date): Date {
    if (!DateRules.isValidDate(value)) {
      throw MovementError.invalidOccurredAt();
    }

    return value;
  }

  static kind(effects: readonly StockEffect[]): MovementKind {
    const [first, second] = effects;

    if (first === undefined) {
      throw MovementError.missingWarehouse();
    }

    if (second !== undefined) {
      return 'transfer';
    }

    return first.direction === 'in' ? 'inbound' : 'outbound';
  }

  /** El efecto sobre la existencia: el sentido lo dice el efecto, no quien lo aplica. */
  static applyTo(effect: StockEffect, stock: Stock, quantity: Quantity): Stock {
    return effect.direction === 'in' ? stock.increase(quantity) : stock.decrease(quantity);
  }

  /**
   * El efecto, en orden: primero lo que sale, despues lo que entra. De aca se clasifica la clase.
   */
  static effects(
    origin: WarehouseId | null,
    destination: WarehouseId | null,
  ): readonly StockEffect[] {
    if (origin === null && destination === null) {
      throw MovementError.missingWarehouse();
    }

    if (origin !== null && destination !== null && origin.equals(destination)) {
      throw MovementError.selfTransfer();
    }

    const effects: StockEffect[] = [];
    if (origin !== null) {
      effects.push(Object.freeze({ warehouseId: origin, direction: 'out' } as const));
    }
    if (destination !== null) {
      effects.push(Object.freeze({ warehouseId: destination, direction: 'in' } as const));
    }

    return Object.freeze(effects);
  }
}

export type MovementKind = (typeof MovementRules.KINDS)[number];

export interface StockEffect {
  readonly warehouseId: WarehouseId;
  readonly direction: 'in' | 'out';
}
