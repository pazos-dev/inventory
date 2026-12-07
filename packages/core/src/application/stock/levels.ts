import { Quantity } from '../../domain/shared/value-objects/quantity.js';

/**
 * Los tres niveles de un par articulo + almacen: lo fisico que hay, lo que las reservas activas
 * comprometieron y lo disponible, que es la resta de las dos.
 */
export interface StockLevels {
  readonly physical: Quantity;
  readonly reserved: Quantity;
  readonly available: Quantity;
}

/**
 * Disponible para mostrar: la resta no baja de cero, porque una cantidad negativa no existe y un
 * par sobre-reservado no ofrece nada.
 *
 * Solo la disponible se recorta. La comprobacion de una reserva nueva usa la resta cruda, asi el
 * par sobre-reservado rechaza todo lo que se le pida hasta que se libere o se consuma algo.
 */
export function availableLevel(physical: Quantity, reserved: Quantity): Quantity {
  return new Quantity(Math.max(0, physical.value - reserved.value));
}
