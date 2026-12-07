import { Movement, MovementError, type CreateMovementDto } from '../../domain/movement/index.js';
import { MovementRules, type StockEffect } from '../../domain/movement/rules.js';
import type { ArticleId } from '../../domain/shared/index.js';
import { Quantity } from '../../domain/shared/value-objects/quantity.js';
import { Stock } from '../../domain/stock/index.js';
import { StockRules } from '../../domain/stock/rules.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';
import type { StockKey, StockMinimumKey } from '../stock/index.js';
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

/** Clave de lectura de un efecto: la identidad completa de la existencia que va a tocar. */
function stockKey(articleId: ArticleId, effect: StockEffect): StockKey {
  return {
    articleId,
    warehouseId: effect.warehouseId,
    lotId: effect.lotId,
    locationId: effect.locationId,
  };
}

/** Clave en memoria para correlacionar lo leido con cada efecto sin depender del orden. */
function identity(entry: StockKey): string {
  return JSON.stringify([
    entry.articleId.value,
    entry.warehouseId.value,
    entry.lotId?.value ?? null,
    entry.locationId?.value ?? null,
  ]);
}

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
    totals.set(key, (totals.get(key) ?? new Quantity(0)).add(entry.quantity));
  }

  return totals;
}

/**
 * Avisos de los minimos de los pares que el movimiento toco, en una sola lectura de minimos, otra de
 * existencias y otra de reservas.
 *
 * Se calcula despues de escribir porque dentro de la transaccion la lectura devuelve lo que el
 * movimiento dejo: asi el total del par sale del guardado y no hay que recomponerlo aca. Los pares
 * con minimo se leen de una vez con `findByPairs` y sus reservas con `findActiveFor`: un viaje por par
 * seria un viaje extra por cada par dentro de la transaccion. La comparacion es contra la disponible
 * —fisico menos reservado—, asi un par lleno de existencia comprometida igual se repone. Un par sin
 * minimo no avisa, y estar justo en el minimo tampoco.
 */
async function minimumAlerts(
  deps: MovementDependencies,
  movement: Movement,
): Promise<readonly StockMinimumAlert[]> {
  const minimums = await deps.minimums.findMany(affectedPairs(movement));
  const asking = minimums.filter((minimum) => minimum.minimum !== null);

  if (asking.length === 0) {
    return [];
  }

  const pairs = asking.map(({ articleId, warehouseId }) => ({ articleId, warehouseId }));
  const physical = pairTotals(await deps.stocks.findByPairs(pairs));
  const reserved = pairTotals(await deps.reservations.findActiveFor(pairs));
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

      const current = new Map(
        (
          await deps.stocks.findMany(
            movement.effects.map((effect) => stockKey(movement.articleId, effect)),
          )
        ).map((stock) => [identity(stock), stock] as const),
      );
      const stocks = movement.effects.map((effect) =>
        MovementRules.applyTo(
          effect,
          current.get(identity(stockKey(movement.articleId, effect))) ??
            Stock.zero(movement.articleId, effect.warehouseId, effect.lotId, effect.locationId),
          movement.quantity,
        ),
      );

      await deps.stocks.saveMany(stocks);

      const alerts = await minimumAlerts(deps, movement);

      return { status: 'recorded', movement, stocks, alerts };
    });
  }
}
