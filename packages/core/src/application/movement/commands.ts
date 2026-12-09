import { Movement, MovementError, type CreateMovementDto } from '../../domain/movement/index.js';
import { MovementRules } from '../../domain/movement/rules.js';
import type { Reservation } from '../../domain/reservation/index.js';
import type { ArticleId } from '../../domain/shared/index.js';
import { Quantity } from '../../domain/shared/value-objects/quantity.js';
import { Stock, type StockMinimum } from '../../domain/stock/index.js';
import { StockRules } from '../../domain/stock/rules.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';
import { InsufficientAvailableStockError } from '../reservation/index.js';
import { totalQuantity } from '../shared/quantity-total.js';
import type { StockMinimumKey, StockPair } from '../stock/index.js';
import { stockIdentity } from '../stock/identity.js';
import { availableLevel } from '../stock/levels.js';
import type { MovementDependencies } from './ports.js';

/**
 * Aviso de minimo: la disponible del par articulo + almacen quedo por debajo del minimo.
 *
 * Viaja en el resultado del registro, no como efecto lateral: quien registra el hecho se entera en
 * la misma respuesta y el core no necesita notificar a nadie.
 */
export interface StockMinimumAlert {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly available: Quantity;
  readonly minimum: Quantity;
}

/** Registrar dos veces el mismo hecho no aplica el efecto dos veces: el estado lo dice. */
export type MovementRegistration =
  | {
      readonly status: 'recorded';
      readonly movement: Movement;
      readonly stocks: readonly Stock[];
      readonly alerts: readonly StockMinimumAlert[];
    }
  | { readonly status: 'alreadyRecorded'; readonly movement: Movement };

/** Clave en memoria del par articulo + almacen: el minimo no distingue lotes. */
function pairKey(articleId: ArticleId, warehouseId: WarehouseId): string {
  return JSON.stringify([articleId.value, warehouseId.value]);
}

/** Pares que el movimiento toca, sin repetir: un traslado entre lotes de un almacen toca uno solo. */
function affectedPairs(movement: Movement): readonly StockMinimumKey[] {
  const pairs = new Map<string, StockMinimumKey>();

  for (const effect of movement.effects) {
    pairs.set(pairKey(movement.articleId, effect.warehouseId), {
      articleId: movement.articleId,
      warehouseId: effect.warehouseId,
    });
  }

  return [...pairs.values()];
}

/**
 * Totales por par de algo con cantidad —existencias o reservas—: el minimo no distingue ni lote ni
 * referencia.
 */
function pairTotals(
  entries: readonly {
    readonly articleId: ArticleId;
    readonly warehouseId: WarehouseId;
    readonly quantity: Quantity;
  }[],
): ReadonlyMap<string, Quantity> {
  const totals = new Map<string, Quantity>();

  for (const entry of entries) {
    const key = pairKey(entry.articleId, entry.warehouseId);
    totals.set(key, totalQuantity([entry], totals.get(key)));
  }

  return totals;
}

/**
 * El unico efecto de salida del movimiento: una salida lo tiene y un traslado solo en el origen.
 *
 * Es el lado que compromete existencia, asi que es el unico que se compara con la disponible y el
 * unico cuyo par puede consumir la reserva de la referencia. Una entrada no tiene ninguno.
 */
function outboundPair(movement: Movement): StockPair | null {
  const outbound = movement.effects.find((effect) => effect.direction === 'out');

  if (outbound === undefined) {
    return null;
  }

  return { articleId: movement.articleId, warehouseId: outbound.warehouseId };
}

/**
 * La reserva activa que este hecho consume: la de su referencia, en el par que sale.
 *
 * Se busca entre las activas ya leidas y no por `findByReference`, porque la reserva solo cuenta si
 * es de ese par: una reserva con la misma referencia en otro almacen es de otra orden. La reserva
 * es del par y no del lote, asi que cubre el lote que el movimiento haya declarado.
 */
function reservationToConsume(
  movement: Movement,
  pair: StockPair | null,
  active: readonly Reservation[],
): Reservation | null {
  const reference = movement.reference;

  if (reference === null || pair === null) {
    return null;
  }

  return (
    active.find(
      (reservation) =>
        reservation.reference === reference &&
        reservation.articleId.equals(pair.articleId) &&
        reservation.warehouseId.equals(pair.warehouseId),
    ) ?? null
  );
}

/**
 * La disponible del par para este hecho: la fisica menos las reservas activas que el hecho no
 * consume.
 *
 * La reserva propia no resta porque deja de estar activa en la misma transaccion, y por eso una
 * venta con su reserva entra aunque otras ordenes hayan comprometido el resto del par. La resta es
 * cruda, sin recortar: un par sobre-reservado rechaza todo lo que se le pida, como en el alta de una
 * reserva.
 */
function pairAvailable(
  pair: StockPair,
  physical: ReadonlyMap<string, Quantity>,
  reserved: ReadonlyMap<string, Quantity>,
  consumed: Reservation | null,
): number {
  const key = pairKey(pair.articleId, pair.warehouseId);
  const committed = (reserved.get(key)?.value ?? 0) - (consumed?.quantity.value ?? 0);

  return (physical.get(key)?.value ?? 0) - committed;
}

/**
 * Avisos de los minimos de los pares que el movimiento toco, con una sola lectura de existencias.
 *
 * Se calcula despues de escribir porque dentro de la transaccion la lectura devuelve lo que el
 * movimiento dejo: asi el total del par sale del guardado y no hay que recomponerlo aca. Las reservas
 * no se vuelven a pedir: entre la lectura del registro y este punto lo unico que cambio es la reserva
 * que el hecho consumio, asi que la foto de despues es la de antes menos esa. La comparacion es
 * contra la disponible —fisico menos reservado—, asi un par lleno de existencia comprometida igual se
 * repone. Un par sin minimo no avisa, y estar justo en el minimo tampoco.
 */
async function minimumAlerts(
  deps: MovementDependencies,
  asking: readonly StockMinimum[],
  active: readonly Reservation[],
  consumed: Reservation | null,
): Promise<readonly StockMinimumAlert[]> {
  if (asking.length === 0) {
    return [];
  }

  const pairs = asking.map(({ articleId, warehouseId }) => ({ articleId, warehouseId }));
  // Lee lo que `saveMany` acaba de escribir, no la lectura de antes repetida.
  const physical = pairTotals(await deps.stocks.findByPairs(pairs));
  // Las reservas son las que se leyeron antes de escribir menos la que el hecho consume: una reserva
  // que otra transaccion commitee en el medio no entra en este aviso. El aviso es informativo y la
  // ventana es la misma que tenia la segunda lectura que esto reemplaza, asi que se prefiere el viaje
  // menos a una foto que igual no puede ser exacta bajo el aislamiento por defecto.
  const reserved = pairTotals(
    active.filter((reservation) => consumed === null || !reservation.equals(consumed)),
  );
  const alerts: StockMinimumAlert[] = [];

  for (const minimum of asking) {
    const threshold = minimum.minimum;

    if (threshold === null) {
      continue;
    }

    const key = pairKey(minimum.articleId, minimum.warehouseId);
    const available = availableLevel(
      physical.get(key) ?? new Quantity(0),
      reserved.get(key) ?? new Quantity(0),
    );

    if (StockRules.isBelowMinimum(available, threshold)) {
      alerts.push({
        articleId: minimum.articleId,
        warehouseId: minimum.warehouseId,
        available,
        minimum: threshold,
      });
    }
  }

  return alerts;
}

/**
 * Cada efecto que declara ubicacion tiene que apuntar a una ubicacion de su propio almacen.
 *
 * Lo pregunta quien registra el hecho y no el dominio: la ubicacion es un dato de otro modulo y el
 * dominio no tiene repositorios. Se hace antes de abrir la transaccion por la misma razon que el
 * catalogo: una tabla ajena no puede retener el lock del movimiento insertado.
 */
async function assertLocations(deps: MovementDependencies, movement: Movement): Promise<void> {
  for (const effect of movement.effects) {
    const locationId = effect.locationId;

    if (locationId === null) {
      continue;
    }

    if (!(await deps.locations.existsIn(effect.warehouseId, locationId))) {
      throw MovementError.locationNotInWarehouse(locationId.value, effect.warehouseId.value);
    }
  }
}

export class MovementCommands {
  private constructor() {}

  /** Registra el hecho y aplica su efecto: todo o nada, y la repeticion la resuelve el adaptador. */
  static async register(
    deps: MovementDependencies,
    dto: CreateMovementDto,
  ): Promise<MovementRegistration> {
    const movement = new Movement(dto);

    // Afuera de la transaccion: el catalogo es otro proyecto, y una caida suya no puede retener el lock del insert.
    const article = await deps.articles.describe(movement.articleId);

    if (!article.exists) {
      throw MovementError.unknownArticle();
    }

    MovementRules.assertLotPolicy(movement.effects, article.lotPolicy);
    await assertLocations(deps, movement);

    return deps.unitOfWork.run<MovementRegistration>(async () => {
      const insertion = await deps.movements.insert(movement);
      if (insertion.status === 'alreadyRecorded') {
        return { status: 'alreadyRecorded', movement: insertion.movement };
      }

      const pairs = affectedPairs(movement);
      const outbound = outboundPair(movement);

      // El hecho primero y la existencia despues: es el orden de la ventana de reconstruccion
      // (`lock table movement, stock`), y al reves los dos caminos se cruzarian. Con el par bloqueado,
      // la lectura de abajo y el `saveMany` que sale de ella son un solo paso frente a otro registro.
      await deps.stocks.lockByPairs(pairs);

      // Una sola lectura por par cubre las dos cosas que el registro necesita: la existencia de cada
      // identidad que el efecto toca y el total fisico del par contra el que se mide la disponible.
      // Leerla por identidad con `findMany` seria un viaje mas para el mismo dato.
      const pairStocks = await deps.stocks.findByPairs(pairs);
      // Los minimos se leen antes de escribir para saber si el aviso necesita las reservas: una
      // entrada sin minimo no compite con ninguna, asi que pedirlas seria un viaje que no cambia una
      // decision.
      const asking = (await deps.minimums.findMany(pairs)).filter(
        (minimum) => minimum.minimum !== null,
      );
      // Las activas de esos pares, de una vez: la de la referencia es la que este hecho consume y
      // las demas son lo que la salida no puede tocar. El aviso de abajo deriva de esta lectura y no
      // la repite, porque el consumo es lo unico que el registro cambia en reservas.
      const active =
        outbound === null && asking.length === 0 ? [] : await deps.reservations.findActiveFor(pairs);
      const current = new Map(
        pairStocks.map((stock) => [stockIdentity(stock.articleId, stock), stock] as const),
      );
      const consumed = reservationToConsume(movement, outbound, active);

      // Todo lo que puede rechazar el hecho se decide antes de escribir: ni la existencia ni el
      // estado de la reserva se tocan si la disponible no alcanza.
      if (outbound !== null) {
        if (consumed !== null && consumed.quantity.value < movement.quantity.value) {
          // La reserva de la referencia no cubre el hecho: lo disponible para esta salida es lo que
          // esa reserva comprometio, no lo que quede en el resto del par.
          throw InsufficientAvailableStockError.exceeds(
            outbound,
            consumed.quantity.value,
            movement.quantity.value,
          );
        }

        const available = pairAvailable(
          outbound,
          pairTotals(pairStocks),
          pairTotals(active),
          consumed,
        );

        if (movement.quantity.value > available) {
          throw InsufficientAvailableStockError.exceeds(outbound, available, movement.quantity.value);
        }
      }

      if (consumed !== null) {
        await deps.reservationWriter.updateStatus(consumed.id, 'consumed');
      }

      const stocks = movement.effects.map((effect) =>
        MovementRules.applyTo(
          effect,
          current.get(stockIdentity(movement.articleId, effect)) ??
            Stock.zero(movement.articleId, effect.warehouseId, effect.lotId, effect.locationId),
          movement.quantity,
        ),
      );

      await deps.stocks.saveMany(stocks);

      const alerts = await minimumAlerts(deps, asking, active, consumed);

      return { status: 'recorded', movement, stocks, alerts };
    });
  }
}
