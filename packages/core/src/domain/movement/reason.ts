/**
 * Vocabulario de motivos: por que ocurre el hecho, no que se hace con el.
 *
 * Es un conjunto cerrado y no texto libre: un motivo nuevo es una decision del producto, y quien
 * lista o filtra el historial necesita una lista de valores sobre la que pueda cerrar un tipo.
 */
export const MOVEMENT_REASONS = Object.freeze([
  'purchase',
  'return',
  'sale',
  'repair',
  'writeOff',
  'adjustment',
] as const);

export type MovementReason = (typeof MOVEMENT_REASONS)[number];

/**
 * Direccion que admite cada motivo.
 *
 * El motivo y los almacenes tienen que decir lo mismo: una venta no puede meter existencia en el
 * inventario. `both` es el motivo que no limita el sentido del hecho, como un ajuste de conteo.
 */
export const REASON_DIRECTIONS: Record<MovementReason, 'in' | 'out' | 'both'> = Object.freeze({
  purchase: 'in',
  return: 'both',
  sale: 'out',
  repair: 'out',
  writeOff: 'out',
  adjustment: 'both',
});
