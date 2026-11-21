import { Quantity } from '../shared/value-objects/quantity.js';
import { DateRules } from '../shared/rules/date.js';
import { NumberRules } from '../shared/rules/number.js';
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

  static kind(origin: WarehouseId | null, destination: WarehouseId | null): MovementKind {
    if (origin !== null && destination !== null) {
      if (origin.equals(destination)) {
        throw MovementError.selfTransfer();
      }

      return 'transfer';
    }

    if (destination !== null) {
      return 'inbound';
    }

    if (origin !== null) {
      return 'outbound';
    }

    throw MovementError.missingWarehouse();
  }
}

export type MovementKind = (typeof MovementRules.KINDS)[number];
