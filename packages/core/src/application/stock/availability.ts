import { ArticleId } from '../../domain/shared/index.js';
import type { Reservation } from '../../domain/reservation/index.js';
import { StockRules } from '../../domain/stock/rules.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { ReservationReader, ReservationReadOptions } from '../reservation/index.js';
import { totalQuantity } from '../shared/quantity-total.js';
import { availableLevel, type StockLevels } from './levels.js';
import type { StockKey, StockPair, StockReader } from './ports.js';

/**
 * La existencia sobre la que se pregunta, tal como llega del borde.
 *
 * `lotId` y `locationId` ausentes o `null` son la existencia sin lote y la que no esta ubicada, que
 * son identidades distintas de las que si lo tienen: no son comodines. Los comodines son del lado de
 * la reserva, y por eso no se imputan aca (ver `namesKey`).
 */
export interface AvailabilityKeyInput {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly lotId?: string | null;
  readonly locationId?: string | null;
}

/** El par articulo + almacen: la menor pregunta que compromete una reserva. */
export interface AvailabilityPairInput {
  readonly articleId: string;
  readonly warehouseId: string;
}

/**
 * Una reserva cuenta para una existencia concreta solo si la nombra entera.
 *
 * Una reserva sin lote o sin ubicacion es «cualquiera» y compromete el par, no una fila: imputarla a
 * una existencia concreta seria inventar el lote que nadie eligio. El reparto por lote es del consumo.
 */
function namesKey(reservation: Reservation, key: StockKey): boolean {
  return (
    reservation.lotId !== null &&
    reservation.locationId !== null &&
    reservation.lotId.value === key.lotId?.value &&
    reservation.locationId.value === key.locationId?.value
  );
}

function keyOf(input: AvailabilityKeyInput): StockKey {
  return {
    articleId: new ArticleId(input.articleId),
    warehouseId: new WarehouseId(input.warehouseId),
    lotId: StockRules.lotOrNull(input.lotId),
    locationId: StockRules.locationOrNull(input.locationId),
  };
}

/** El par articulo + almacen, armado igual por las tres consultas y por el reparto por lote. */
export function pairOf(input: AvailabilityPairInput): StockPair {
  return {
    articleId: new ArticleId(input.articleId),
    warehouseId: new WarehouseId(input.warehouseId),
  };
}

/**
 * Cuanto queda disponible: la existencia menos lo que la compromete, con dos granularidades.
 *
 * `exact` pregunta por una existencia —un lote en una ubicacion— y `byPair` por el par articulo +
 * almacen cruzando lotes y ubicaciones. La disponible se deriva de las dos lecturas y se recorta en
 * cero; nunca se guarda, porque seria estado redundante que hay que mantener en cada rama de
 * escritura y en la reconstruccion.
 *
 * Es una lectura, no una transaccion: la foto de las existencias y la de las reservas pueden no
 * coincidir. Cada pregunta hace una sola lectura de reservas y no un viaje por clave; la exacta
 * filtra esa misma lista.
 *
 * Recibe los dos puertos, a diferencia de `StockQueries`, porque ninguna de sus preguntas se contesta
 * con uno solo.
 */
export class AvailabilityQueries {
  readonly #stocks: StockReader;
  readonly #reservations: ReservationReader;

  constructor(stocks: StockReader, reservations: ReservationReader) {
    this.#stocks = stocks;
    this.#reservations = reservations;
  }

  /**
   * La disponible de una existencia: su cantidad fisica menos lo comprometido contra ella.
   *
   * Lo comprometido se informa tal cual, aunque supere a la fisica: solo lo disponible se recorta. La
   * existencia que todavia no tiene fila responde fisica cero con lo comprometido intacto.
   */
  async exact(input: AvailabilityKeyInput, options?: ReservationReadOptions): Promise<StockLevels> {
    // El par se arma una sola vez: el pedido de quien llama puede cambiar mientras la primera lectura
    // esta en vuelo, y las dos tienen que hablar del mismo par.
    const key = keyOf(input);
    const pair = pairOf(input);
    const physical = totalQuantity(await this.#stocks.findMany([key]));
    const committed = await this.#reservations.findActiveFor([pair], options);
    const reserved = totalQuantity(committed.filter((one) => namesKey(one, key)));

    return { physical, reserved, available: availableLevel(physical, reserved) };
  }

  /**
   * La disponible del par: todas sus existencias menos todas sus reservas, aunque la reserva nombre
   * un lote o una ubicacion —la reserva es del par, y una reserva con lote bloquea el par entero—.
   *
   * Es la pregunta de quien solo conoce el almacen. El reparto de lo comprometido por lote no se
   * responde aca.
   */
  async byPair(input: AvailabilityPairInput, options?: ReservationReadOptions): Promise<StockLevels> {
    // Igual que en `exact`: una sola lectura del par para las dos consultas.
    const pair = pairOf(input);
    const physical = totalQuantity(await this.#stocks.findByPairs([pair]));
    const reserved = totalQuantity(await this.#reservations.findActiveFor([pair], options));

    return { physical, reserved, available: availableLevel(physical, reserved) };
  }
}
