import type { LocationId } from '../location/index.js';
import { ArticleId } from '../shared/index.js';
import type { Quantity } from '../shared/value-objects/quantity.js';
import type { WarehouseId } from '../warehouse/index.js';
import type { CreateMovementDto } from './dto.js';
import type { MovementReason } from './reason.js';
import { MovementRules, type MovementKind, type StockEffect } from './rules.js';
import { MovementId } from './value-objects/movement-id.js';

/**
 * Movimiento de existencia: un hecho del historial de un articulo entre almacenes.
 *
 * Entidad: cada movimiento tiene identidad propia y no se corrige; si hubo un error, se registra
 * otro que lo compensa. La cantidad es siempre positiva y la clase —entrada, salida o traslado—
 * la deduce el core a partir de los almacenes.
 *
 * El constructor solo asigna: cada dato pasa por su regla, y la regla es la que valida o falla.
 * `occurredAt` es la fecha del negocio; el movimiento no consulta si el articulo o los almacenes
 * existen, porque el dominio no tiene repositorios.
 *
 * El lote y la ubicacion no se deducen ni se reparten: los declara quien registra el hecho, uno por
 * lado. Un movimiento sin lote afecta la existencia sin lote del almacen que corresponda, y uno sin
 * ubicacion, la existencia sin ubicar; si el articulo se sigue por lote lo decide el catalogo.
 *
 * El motivo explica el hecho y ademas lo limita: cada motivo admite ciertas direcciones, asi que
 * una venta no puede aumentar la existencia. La referencia es opaca: el core la guarda recortada y
 * no la usa para decidir nada.
 */
export class Movement {
  readonly id: MovementId;
  readonly articleId: ArticleId;
  readonly reason: MovementReason;
  readonly reference: string | null;
  readonly origin: WarehouseId | null;
  readonly destination: WarehouseId | null;
  readonly originLocation: LocationId | null;
  readonly destinationLocation: LocationId | null;
  readonly kind: MovementKind;
  readonly effects: readonly StockEffect[];
  readonly quantity: Quantity;
  readonly occurredAt: Date;

  constructor(dto: CreateMovementDto) {
    this.id = new MovementId(dto.id);
    this.articleId = new ArticleId(dto.articleId);
    this.reason = MovementRules.reason(dto.reason);
    this.reference = MovementRules.reference(dto.reference);
    this.origin = MovementRules.warehouseOrNull(dto.originWarehouseId);
    this.destination = MovementRules.warehouseOrNull(dto.destinationWarehouseId);
    this.originLocation = MovementRules.locationOrNull(dto.originLocationId);
    this.destinationLocation = MovementRules.locationOrNull(dto.destinationLocationId);
    this.quantity = MovementRules.quantity(dto.quantity);
    this.occurredAt = MovementRules.occurredAt(dto.occurredAt);
    this.effects = MovementRules.effects(
      this.origin,
      this.destination,
      MovementRules.lotOrNull(dto.originLotId),
      MovementRules.lotOrNull(dto.destinationLotId),
      this.originLocation,
      this.destinationLocation,
    );
    MovementRules.assertReasonDirections(this.effects, this.reason);
    this.kind = MovementRules.kind(this.effects);
    Object.freeze(this);
  }

  /** Igualdad por identidad: dos movimientos con el mismo id son el mismo hecho. */
  equals(other: Movement): boolean {
    return this.id.equals(other.id);
  }
}
