import { Movement, MovementError, type CreateMovementDto } from '../../domain/movement/index.js';
import { MovementRules } from '../../domain/movement/rules.js';
import { Stock } from '../../domain/stock/index.js';
import type { MovementDependencies } from './ports.js';

/** Registrar dos veces el mismo hecho no aplica el efecto dos veces: el estado lo dice. */
export type MovementRegistration =
  | { readonly status: 'recorded'; readonly movement: Movement; readonly stocks: readonly Stock[] }
  | { readonly status: 'alreadyRecorded'; readonly movement: Movement };

export class MovementCommands {
  private constructor() {}

  /** Registra el hecho y aplica su efecto: todo o nada, y la repeticion la resuelve el adaptador. */
  static async register(
    deps: MovementDependencies,
    dto: CreateMovementDto,
  ): Promise<MovementRegistration> {
    const movement = new Movement(dto);

    // Afuera de la transaccion: el catalogo es otro proyecto, y una caida suya no puede retener el lock del insert.
    if (!(await deps.articles.exists(movement.articleId))) {
      throw MovementError.unknownArticle();
    }

    return deps.unitOfWork.run<MovementRegistration>(async () => {
      const insertion = await deps.movements.insert(movement);
      if (insertion.status === 'alreadyRecorded') {
        return { status: 'alreadyRecorded', movement: insertion.movement };
      }

      const current = new Map(
        (
          await deps.stocks.findMany(
            movement.articleId,
            movement.effects.map((effect) => effect.warehouseId),
          )
        ).map((stock) => [stock.warehouseId.value, stock] as const),
      );
      const stocks = movement.effects.map((effect) =>
        MovementRules.applyTo(
          effect,
          current.get(effect.warehouseId.value) ??
            Stock.zero(movement.articleId, effect.warehouseId),
          movement.quantity,
        ),
      );

      await deps.stocks.saveMany(stocks);

      return { status: 'recorded', movement, stocks };
    });
  }
}
