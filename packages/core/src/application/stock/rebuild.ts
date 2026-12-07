import { MovementRules, type StockEffect } from '../../domain/movement/rules.js';
import type { ArticleId } from '../../domain/shared/index.js';
import { Stock, StockError } from '../../domain/stock/index.js';
import type { MovementReader, UnitOfWork } from '../movement/index.js';
import { PaginationRules } from '../shared/pagination/rules.js';
import { StockRebuildError } from './errors.js';
import type { StockRepository } from './ports.js';

/** Lo que la reconstruccion necesita: el historial, las existencias y la transaccion que las escribe. */
export interface StockRebuildDependencies {
  readonly movements: MovementReader;
  readonly stocks: StockRepository;
  readonly unitOfWork: UnitOfWork;
}

/** Cuantos movimientos se aplicaron y las existencias que el historial produce. */
export interface StockRebuildResult {
  readonly movements: number;
  readonly stocks: readonly Stock[];
}

/**
 * Clave en memoria de una existencia: un JSON de los cuatro valores, no una concatenacion, asi
 * ningun lote ni ninguna ubicacion puede fabricar la clave de otro partiendo el separador. El
 * articulo lo aporta el movimiento y el almacen, el lote y la ubicacion el efecto, que es la
 * identidad que la existencia va a tocar.
 */
function identity(articleId: ArticleId, effect: StockEffect): string {
  return JSON.stringify([
    articleId.value,
    effect.warehouseId.value,
    effect.lotId?.value ?? null,
    effect.locationId?.value ?? null,
  ]);
}

export class StockRebuild {
  private constructor() {}

  /**
   * Reconstruye las existencias aplicando el historial entero desde cero.
   *
   * Es una operacion de mantenimiento, no un comando: no crea movimientos, no toca el almacen y no
   * falla porque la existencia guardada difiera de la reconstruida —la pisa y devuelve la que el
   * historial produce—. Lo unico que la detiene es un historial incoherente, y ahi falla con el
   * movimiento que la rompio.
   *
   * Depende del orden de registro que promete `MovementReader.list`: aplicar las paginas en ese orden es lo
   * mismo que aplicar la historia completa. Los efectos se aplican con `MovementRules.applyTo`, asi
   * que quien aumenta y quien disminuye lo sigue diciendo el dominio, no esta reconstruccion. Lee el
   * historial y reemplaza el guardado adentro de la misma transaccion: leer afuera y escribir despues
   * perderia el movimiento que entra en el medio. El adaptador tiene que dar el aislamiento que eso
   * exige (snapshot de lectura o bloqueo).
   */
  static async run(
    deps: StockRebuildDependencies,
    query?: { readonly pageSize?: number },
  ): Promise<StockRebuildResult> {
    const pageSize = PaginationRules.limit(query?.pageSize ?? PaginationRules.MAX_LIMIT);

    // Todo adentro de una transaccion: el historial que se lee y la existencia que se escribe tienen
    // que ser el mismo instante. Leer afuera y escribir despues pierde el movimiento que entro en el
    // medio, asi que la unidad de trabajo se abre pidiendo un snapshot: pagina a pagina, la historia
    // solo se compone si todas las paginas son el mismo instante.
    return deps.unitOfWork.run<StockRebuildResult>(async () => {
      const rebuilt = new Map<string, Stock>();
      let movements = 0;
      let offset = 0;

      for (;;) {
        const page = await deps.movements.list({ limit: pageSize, offset });

        for (const movement of page) {
          movements += 1;

          for (const effect of movement.effects) {
            const key = identity(movement.articleId, effect);
            const current =
              rebuilt.get(key) ??
              Stock.zero(movement.articleId, effect.warehouseId, effect.lotId, effect.locationId);

            try {
              rebuilt.set(key, MovementRules.applyTo(effect, current, movement.quantity));
            } catch (error) {
              if (error instanceof StockError && error.name === 'InsufficientStockError') {
                throw StockRebuildError.inconsistentHistory(movement.id, error);
              }

              throw error;
            }
          }
        }

        if (page.length < pageSize) {
          break;
        }

        offset += page.length;
      }

      const stocks = [...rebuilt.values()];

      // Reconstruir es reemplazar: lo que el historial no produce no existe, historial vacio incluido.
      await deps.stocks.replaceAll(stocks);

      return { movements, stocks };
    }, { isolation: 'snapshot' });
  }
}
