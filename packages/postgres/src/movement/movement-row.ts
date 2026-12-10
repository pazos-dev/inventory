import { Movement } from '@pazos-dev/inventory-core';

/**
 * Columnas con las que se reconstruye un movimiento.
 *
 * Van listadas y no con `select *` para que la lectura nombre lo que necesita: una columna nueva del
 * esquema no cambia lo que el adaptador devuelve, y el orden de las columnas deja de importar.
 *
 * `company_id` va primero porque encabeza la clave y acota toda consulta. La entidad no lo lleva: la
 * empresa es el alcance del motor, no un dato del hecho.
 */
export const MOVEMENT_COLUMNS =
  'company_id, id, article_id, reason, reference, origin_warehouse_id, origin_lot_id, ' +
  'origin_location_id, destination_warehouse_id, destination_lot_id, destination_location_id, ' +
  'quantity, occurred_at';

/** Fila cruda de `movement`, sin interpretar: lote y ubicacion son columnas opcionales por lado. */
export type MovementRow = {
  readonly company_id: string;
  readonly id: string;
  readonly article_id: string;
  readonly reason: string;
  readonly reference: string | null;
  readonly origin_warehouse_id: string | null;
  readonly origin_lot_id: string | null;
  readonly origin_location_id: string | null;
  readonly destination_warehouse_id: string | null;
  readonly destination_lot_id: string | null;
  readonly destination_location_id: string | null;
  readonly quantity: number;
  readonly occurred_at: Date;
};

/**
 * El movimiento vuelve por su constructor y no por asignacion de campos: el dominio revalida lo que
 * lee, y los efectos —con su lote y su ubicacion— se derivan de las mismas reglas que al registrarlo.
 *
 * `occurred_at` es `timestamptz`, que guarda el instante: el driver lo devuelve como `Date` y la
 * regla del dominio lo acepta tal cual, sin pasar por cadena.
 */
export function movementFromRow(row: MovementRow): Movement {
  return new Movement({
    id: row.id,
    articleId: row.article_id,
    reason: row.reason,
    reference: row.reference,
    originWarehouseId: row.origin_warehouse_id,
    originLotId: row.origin_lot_id,
    originLocationId: row.origin_location_id,
    destinationWarehouseId: row.destination_warehouse_id,
    destinationLotId: row.destination_lot_id,
    destinationLocationId: row.destination_location_id,
    quantity: row.quantity,
    occurredAt: row.occurred_at,
  });
}
