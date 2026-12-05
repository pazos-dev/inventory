/**
 * Datos crudos con los que se registra un movimiento.
 *
 * No incluye la clase del movimiento: el core la deduce de los almacenes. `quantity` es siempre
 * positiva, porque el sentido ya lo dice la clase deducida. `occurredAt` es la fecha del negocio
 * (cuando ocurrio el hecho), distinta de la fecha de actualizacion, que es de la persistencia.
 *
 * El lote lo declara quien registra el hecho, uno por almacen: no hay asignacion automatica ni
 * politica de reparto. Omitirlo significa que el movimiento toca la existencia sin lote.
 */
export interface CreateMovementDto {
  readonly id: string;
  readonly articleId: string;
  /** Almacen de origen, o null cuando el articulo solo entra. */
  readonly originWarehouseId: string | null;
  /** Almacen de destino, o null cuando el articulo solo sale. */
  readonly destinationWarehouseId: string | null;
  /** Lote que sale del origen; ausente o null es la existencia sin lote. */
  readonly originLotId?: string | null;
  /** Lote que entra al destino; ausente o null es la existencia sin lote. */
  readonly destinationLotId?: string | null;
  readonly quantity: number;
  readonly occurredAt: Date;
}
