import { Quantity } from '../../domain/shared/value-objects/quantity.js';

/**
 * Suma de cantidades de lo ya leido: el listado entero, un par o lo comprometido se cuentan igual.
 *
 * `from` deja seguir sumando sobre un total previo, que es como el registro agrupa por par sin
 * recorrer dos veces la misma lectura. No lee nada: quien suma decide cuantas lecturas hace.
 */
export function totalQuantity(
  entries: readonly { readonly quantity: Quantity }[],
  from: Quantity = new Quantity(0),
): Quantity {
  return entries.reduce((total, entry) => total.add(entry.quantity), from);
}
