import type { Movement, MovementId } from '../../domain/movement/index.js';
import type { ArticleId } from '../../domain/shared/index.js';

/**
 * Consulta al motor de catalogo: el articulo que el movimiento referencia existe.
 *
 * El inventario no posee el articulo ni puede consultarlo por su cuenta: el catalogo es otro
 * proyecto. Este puerto es el unico punto por donde el core pregunta por el, y a proposito solo
 * pregunta si existe; el formato del codigo, el nombre y la unidad de medida son del catalogo.
 */
export interface ArticleCatalog {
  exists(id: ArticleId): Promise<boolean>;
}

/** Historial de movimientos. Cada hecho se guarda una vez y no se corrige. */
export interface MovementRepository {
  findById(id: MovementId): Promise<Movement | null>;
  save(movement: Movement): Promise<void>;
}

/**
 * Limite de una transaccion, para que un movimiento y las existencias que toca se escriban juntos.
 *
 * El core no sabe de motores: pide que un trabajo se ejecute de forma atomica y el adaptador lo
 * resuelve con su mecanismo (transaccion SQL, sesion, unidad de trabajo). Si el trabajo falla, nada
 * de lo escrito queda.
 */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}
