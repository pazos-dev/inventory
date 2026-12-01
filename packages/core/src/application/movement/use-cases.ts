import { Movement, MovementError, type CreateMovementDto } from '../../domain/movement/index.js';
import type { ArticleId } from '../../domain/shared/index.js';
import { Stock } from '../../domain/stock/index.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';
import type { StockRepository } from '../stock/index.js';
import type { ArticleCatalog, MovementRepository, UnitOfWork } from './ports.js';

/**
 * Resultado de registrar un movimiento.
 *
 * Registrar dos veces el mismo hecho no es una falla: la orden se repitio y el efecto sigue siendo
 * uno solo. El estado `alreadyRecorded` lo dice explicitamente para que quien reintenta lo sepa.
 * Entre procesos distintos la garantia no la da esta lectura: la da el adaptador, con un indice
 * unico sobre la identidad del movimiento.
 */
export type MovementRegistration =
  | { readonly status: 'recorded'; readonly movement: Movement; readonly stocks: readonly Stock[] }
  | { readonly status: 'alreadyRecorded'; readonly movement: Movement };

/**
 * Casos de uso del movimiento.
 *
 * Registrar un movimiento es el unico lugar del core donde un hecho del historial y la existencia
 * que lo refleja se escriben juntos: el movimiento dice que paso y la existencia dice cuanto quedo,
 * y las dos cosas tienen que ser verdad a la vez o no serlo ninguna.
 */
export class MovementUseCases {
  private constructor() {}

  /**
   * Registra un movimiento y aplica su efecto sobre las existencias que toca.
   *
   * El orden importa: el DTO se valida construyendo la entidad, la identidad repetida se resuelve
   * sin abrir una transaccion, y recien despues se pregunta al catalogo por el articulo. La
   * decision que vale sobre la repeticion se toma otra vez adentro de la transaccion, porque una
   * lectura de afuera puede quedar vieja antes de escribir. Todo lo que escribe entra en una sola
   * transaccion: una salida sin existencia no deja un movimiento suelto.
   *
   * La existencia que no existe se crea en cero: es la proyeccion del historial, y una salida sobre
   * cero falla con `InsufficientStockError` sin necesidad de una regla aparte.
   */
  static async register(
    movements: MovementRepository,
    stocks: StockRepository,
    articles: ArticleCatalog,
    unitOfWork: UnitOfWork,
    dto: CreateMovementDto,
  ): Promise<MovementRegistration> {
    const movement = new Movement(dto);

    // Camino del reintento: ya registrado, no hace falta abrir la transaccion ni preguntar por el
    // catalogo, que puede haber dejado de conocer el articulo.
    const known = await movements.findById(movement.id);
    if (known !== null) {
      return { status: 'alreadyRecorded', movement: known };
    }

    if (!(await articles.exists(movement.articleId))) {
      throw MovementError.unknownArticle();
    }

    return unitOfWork.run<MovementRegistration>(async () => {
      // La decision autorizada es esta: adentro de la transaccion lo que escribio otro proceso ya
      // esta a la vista. La lectura de arriba solo evita abrir una transaccion para reintentar.
      const recorded = await movements.findById(movement.id);
      if (recorded !== null) {
        return { status: 'alreadyRecorded', movement: recorded };
      }

      const affected: Stock[] = [];

      if (movement.origin !== null) {
        const origin = await MovementUseCases.current(stocks, movement.articleId, movement.origin);
        const decreased = origin.decrease(movement.quantity);
        await stocks.save(decreased);
        affected.push(decreased);
      }

      if (movement.destination !== null) {
        const destination = await MovementUseCases.current(
          stocks,
          movement.articleId,
          movement.destination,
        );
        const increased = destination.increase(movement.quantity);
        await stocks.save(increased);
        affected.push(increased);
      }

      await movements.save(movement);

      return { status: 'recorded', movement, stocks: affected };
    });
  }

  /** La existencia de ese par, o una en cero: el primer ingreso la crea. */
  private static async current(
    stocks: StockRepository,
    articleId: ArticleId,
    warehouseId: WarehouseId,
  ): Promise<Stock> {
    const found = await stocks.find(articleId, warehouseId);
    if (found !== null) {
      return found;
    }

    return new Stock({ articleId: articleId.value, warehouseId: warehouseId.value, quantity: 0 });
  }
}
