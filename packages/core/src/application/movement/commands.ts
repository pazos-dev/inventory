import { Movement, MovementError, type CreateMovementDto } from '../../domain/movement/index.js';
import { MovementRules, type StockEffect } from '../../domain/movement/rules.js';
import type { ArticleId } from '../../domain/shared/index.js';
import { Stock } from '../../domain/stock/index.js';
import type { StockKey } from '../stock/index.js';
import type { MovementDependencies } from './ports.js';

/** Registrar dos veces el mismo hecho no aplica el efecto dos veces: el estado lo dice. */
export type MovementRegistration =
  | { readonly status: 'recorded'; readonly movement: Movement; readonly stocks: readonly Stock[] }
  | { readonly status: 'alreadyRecorded'; readonly movement: Movement };

/** Clave de lectura de un efecto: la identidad completa de la existencia que va a tocar. */
function stockKey(articleId: ArticleId, effect: StockEffect): StockKey {
  return { articleId, warehouseId: effect.warehouseId, lotId: effect.lotId };
}

/** Clave en memoria para correlacionar lo leido con cada efecto sin depender del orden. */
function identity(entry: StockKey): string {
  return JSON.stringify([
    entry.articleId.value,
    entry.warehouseId.value,
    entry.lotId?.value ?? null,
  ]);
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
            Stock.zero(movement.articleId, effect.warehouseId, effect.lotId),
          movement.quantity,
        ),
      );

      await deps.stocks.saveMany(stocks);

      return { status: 'recorded', movement, stocks };
    });
  }
}
