import type { MovementId } from '../../domain/movement/index.js';
import { MovementRules } from '../../domain/movement/rules.js';
import { Stock, StockError } from '../../domain/stock/index.js';
import type { MovementReader, UnitOfWork } from '../movement/index.js';
import { PaginationRules } from '../shared/pagination/rules.js';
import { StockRebuildError } from './errors.js';
import { stockIdentity } from './identity.js';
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
   * Depende del orden de registro que promete `MovementReader`: `listAfter` devuelve lo que va despues
   * del cursor en ese mismo orden, asi que aplicar las paginas una tras otra es lo mismo que aplicar
   * la historia completa.
   *
   * La pagina es la del flujo (`PaginationRules.MAX_STREAM_LIMIT`, mil) y no la de un listado (cien):
   * ese techo existe para que una pantalla no pida la tabla entera, y aca el que pagina es esta
   * reconstruccion leyendo el historial completo. Un millon de movimientos son mil viajes con paginas
   * de mil y diez mil con paginas de cien. Un `pageSize` explicito se valida contra el mismo techo del
   * flujo, para que no quede recortado por debajo del default que reemplaza. Los efectos se aplican con `MovementRules.applyTo`, asi que quien aumenta y
   * quien disminuye lo sigue diciendo el dominio, no esta reconstruccion. Lee el historial y reemplaza
   * el guardado adentro de la misma transaccion: leer afuera y escribir despues perderia el movimiento
   * que entra en el medio. El adaptador tiene que dar el aislamiento y la exclusion que eso exige: la
   * ventana se pide `exclusive` y no solo `snapshot` porque el snapshot solo garantiza que la lectura
   * sea de un instante, no que nadie escriba mientras tanto.
   */
  static async run(
    deps: StockRebuildDependencies,
    query?: { readonly pageSize?: number },
  ): Promise<StockRebuildResult> {
    const pageSize =
      query?.pageSize === undefined
        ? PaginationRules.MAX_STREAM_LIMIT
        : PaginationRules.streamLimit(query.pageSize);

    // Todo adentro de una transaccion: el historial que se lee y la existencia que se escribe tienen
    // que ser el mismo instante. Leer afuera y escribir despues pierde el movimiento que entro en el
    // medio, asi que la unidad de trabajo se abre pidiendo un snapshot: pagina a pagina, la historia
    // solo se compone si todas las paginas son el mismo instante. Y lo pide en exclusiva, porque el
    // snapshot no impide que otro commitee: el que entra en el medio queda en el historial y no en la
    // proyeccion que se escribe.
    return deps.unitOfWork.run<StockRebuildResult>(async () => {
      const rebuilt = new Map<string, Stock>();
      let movements = 0;
      let cursor: MovementId | null = null;

      for (;;) {
        const page = await deps.movements.listAfter(cursor, pageSize);

        for (const movement of page) {
          movements += 1;

          for (const effect of movement.effects) {
            const key = stockIdentity(movement.articleId, effect);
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

        const last = page[page.length - 1];

        // El cursor es el ultimo movimiento aplicado: la proxima pagina arranca donde esta termino y
        // no recorre el indice desde el principio para descartar lo ya leido.
        if (last === undefined) {
          break;
        }

        cursor = last.id;
      }

      const stocks = [...rebuilt.values()];

      // La version de cada existencia la conto el recorrido, asi que se escribe tal cual: `replaceAll`
      // no la compara porque aca el valor lo decide la reconstruccion.
      // Reconstruir es reemplazar: lo que el historial no produce no existe, historial vacio incluido.
      await deps.stocks.replaceAll(stocks);

      return { movements, stocks };
    }, { isolation: 'snapshot', exclusive: true });
  }
}
