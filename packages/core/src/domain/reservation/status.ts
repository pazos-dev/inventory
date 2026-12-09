/**
 * Vocabulario de estados de una reserva.
 *
 * Es un conjunto cerrado y no texto libre: una reserva esta en uno de estos estados, y quien la
 * guarda o la lista necesita una lista de valores sobre la que pueda cerrar un tipo.
 */
export const RESERVATION_STATUSES = Object.freeze([
  'active',
  'consumed',
  'released',
  'expired',
] as const);

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Toda reserva nace activa: el estado no viaja en el DTO de alta. */
export const RESERVATION_INITIAL_STATUS: ReservationStatus = 'active';

/**
 * Transiciones permitidas, por estado de origen.
 *
 * El camino va de `active` a un estado final y nunca vuelve: una reserva consumida, liberada o
 * vencida no esta activa otra vez, asi que los estados finales no tienen salida. Lo permitido es
 * dato y no una cadena de `if`, para que la regla de la transicion y lo que se puede leer del
 * vocabulario digan lo mismo.
 */
export const RESERVATION_TRANSITIONS: Record<ReservationStatus, readonly ReservationStatus[]> =
  Object.freeze({
    active: Object.freeze(['consumed', 'released', 'expired'] as const),
    consumed: Object.freeze([] as const),
    released: Object.freeze([] as const),
    expired: Object.freeze([] as const),
  });
