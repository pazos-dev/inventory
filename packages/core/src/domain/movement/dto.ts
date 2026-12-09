/**
 * Datos crudos con los que se registra un movimiento.
 *
 * No incluye la clase del movimiento: el core la deduce de los almacenes. `quantity` es siempre
 * positiva, porque el sentido ya lo dice la clase deducida. `occurredAt` es la fecha del negocio
 * (cuando ocurrio el hecho), distinta de la fecha de actualizacion, que es de la persistencia.
 *
 * `reason` es obligatorio: un hecho sin motivo no se puede leer ni auditar despues. `reference` es
 * opaca y opcional, la aporta quien registra el hecho; el core no la interpreta.
 *
 * El lote y la ubicacion los declara quien registra el hecho, uno por almacen: no hay asignacion
 * automatica. Si el articulo se sigue por lote, declararlo es obligatorio; si no, declararlo es un
 * error. Omitirlo significa que el movimiento toca la existencia sin lote, y omitir la ubicacion
 * significa que toca la existencia sin ubicar.
 */
export interface CreateMovementDto {
  readonly id: string;
  readonly articleId: string;
  /** Por que ocurre el hecho; el vocabulario lo cierra `MOVEMENT_REASONS`. */
  readonly reason: string;
  /** Referencia opaca del hecho (remito, factura, orden); ausente o null es «sin referencia». */
  readonly reference?: string | null;
  /** Almacen de origen, o null cuando el articulo solo entra. */
  readonly originWarehouseId: string | null;
  /** Almacen de destino, o null cuando el articulo solo sale. */
  readonly destinationWarehouseId: string | null;
  /** Lote que sale del origen; ausente o null es la existencia sin lote. */
  readonly originLotId?: string | null;
  /** Lote que entra al destino; ausente o null es la existencia sin lote. */
  readonly destinationLotId?: string | null;
  /** Ubicacion de la que sale el articulo; ausente o null es la existencia sin ubicar. */
  readonly originLocationId?: string | null;
  /** Ubicacion a la que entra el articulo; ausente o null es la existencia sin ubicar. */
  readonly destinationLocationId?: string | null;
  readonly quantity: number;
  readonly occurredAt: Date;
}
