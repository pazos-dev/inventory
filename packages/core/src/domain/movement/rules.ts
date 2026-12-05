import { Quantity } from '../shared/value-objects/quantity.js';
import { DateRules } from '../shared/rules/date.js';
import { NumberRules } from '../shared/rules/number.js';
import { Stock } from '../stock/index.js';
import { StockRules } from '../stock/rules.js';
import type { LotId } from '../stock/value-objects/lot-id.js';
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

  /** Lote declarado o sin lote: el lote es opcional y `null` es un valor, no una ausencia. */
  static lotOrNull(value: string | null | undefined): LotId | null {
    return StockRules.lotOrNull(value);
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
   *
   * Cada efecto lleva el lote de su almacen: el lote es parte de la identidad de la existencia que
   * toca, asi que dos movimientos del mismo articulo en el mismo almacen pueden afectar existencias
   * distintas. Quien registra el hecho declara ese lote; aca no se reparte nada.
   */
  static effects(
    origin: WarehouseId | null,
    destination: WarehouseId | null,
    originLot: LotId | null,
    destinationLot: LotId | null,
  ): readonly StockEffect[] {
    if (origin === null && destination === null) {
      throw MovementError.missingWarehouse();
    }

    // Un lote sin su almacen no describe ninguna existencia: el par identifica, no el lote solo.
    if ((origin === null && originLot !== null) || (destination === null && destinationLot !== null)) {
      throw MovementError.missingWarehouse();
    }

    // Mover entre dos lotes del mismo almacen si es un movimiento: la identidad es almacen + lote.
    if (
      origin !== null &&
      destination !== null &&
      origin.equals(destination) &&
      StockRules.sameLot(originLot, destinationLot)
    ) {
      throw MovementError.selfTransfer();
    }

    const effects: StockEffect[] = [];
    if (origin !== null) {
      effects.push(
        Object.freeze({ warehouseId: origin, lotId: originLot, direction: 'out' } as const),
      );
    }
    if (destination !== null) {
      effects.push(
        Object.freeze({ warehouseId: destination, lotId: destinationLot, direction: 'in' } as const),
      );
    }

    return Object.freeze(effects);
  }
}

export type MovementKind = (typeof MovementRules.KINDS)[number];

export interface StockEffect {
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
  readonly direction: 'in' | 'out';
}
