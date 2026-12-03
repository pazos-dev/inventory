import type { Movement, MovementId } from '../../domain/movement/index.js';
import type { ArticleId } from '../../domain/shared/index.js';
import type { StockRepository } from '../stock/index.js';
import type { PageQuery } from '../shared/index.js';

/** Consulta al motor de catalogo: el inventario no posee el articulo, solo pregunta si existe. */
export interface ArticleCatalog {
  exists(id: ArticleId): Promise<boolean>;
}

/** `alreadyRecorded` trae el guardado: repetir el hecho no es un error. */
export type MovementInsertion =
  | { readonly status: 'inserted' }
  | { readonly status: 'alreadyRecorded'; readonly movement: Movement };

export interface MovementReader {
  findById(id: MovementId): Promise<Movement | null>;

  /** Hasta `limit` movimientos: el caso de uso pide `limit + 1` y recorta. */
  list(query: PageQuery): Promise<readonly Movement[]>;
}

/** La repeticion la resuelve el adaptador con un indice unico, no una lectura previa. */
export interface MovementWriter {
  insert(movement: Movement): Promise<MovementInsertion>;
}

/** Limite de una transaccion, para que un movimiento y las existencias que toca se escriban juntos. */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export interface MovementDependencies {
  readonly movements: MovementWriter;
  readonly stocks: StockRepository;
  readonly articles: ArticleCatalog;
  readonly unitOfWork: UnitOfWork;
}
