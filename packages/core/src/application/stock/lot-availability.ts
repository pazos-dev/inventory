import type { Reservation } from '../../domain/reservation/index.js';
import type { LotId, Stock } from '../../domain/stock/index.js';
import { Quantity } from '../../domain/shared/value-objects/quantity.js';
import type { ReservationReader, ReservationReadOptions } from '../reservation/index.js';
import { totalQuantity } from '../shared/quantity-total.js';
import { pairOf, type AvailabilityPairInput } from './availability.js';
import { lotIdentity } from './identity.js';
import { availableLevel, type StockLevels } from './levels.js';
import type { LotArrivalKey, LotArrivalReader, StockPair, StockReader } from './ports.js';

/**
 * Los niveles de una identidad del par: un lote, o la existencia sin lote cuando `lotId` es `null`.
 *
 * La fisica es la del lote sumando todas sus ubicaciones, porque la ubicacion no es parte de la
 * identidad que se reparte.
 */
export interface LotStockLevel extends StockLevels {
  readonly lotId: LotId | null;
}

/**
 * Los tres niveles del par y su reparto por lote.
 *
 * Los tres niveles son los mismos numeros que `AvailabilityQueries.byPair` responde para el par, y
 * `lots` los reparte entre las identidades que lo componen. Las entradas suman el par: ni lo fisico
 * ni lo comprometido queda fuera de `lots`, asi el que muestra no puede sumar las entradas y obtener
 * algo distinto del total.
 */
export interface LotStockLevels extends StockLevels {
  readonly lots: readonly LotStockLevel[];
}

/** Lo que se acumula por identidad antes de repartir: la fisica, lo comprometido y su llegada. */
interface LotPosition {
  readonly identity: string;
  readonly lotId: LotId | null;
  physical: Quantity;
  reserved: Quantity;
}

/**
 * La identidad del par: reusa el lote sin lote como una identidad mas, no como un caso aparte.
 *
 * La posicion sin lote se pide siempre, exista o no la existencia sin lote, porque es donde cae lo
 * comprometido que no entra en ningun lote. Una que no acumula nada no aparece en la respuesta.
 */
function positionOf(
  positions: Map<string, LotPosition>,
  pair: StockPair,
  lotId: LotId | null,
): LotPosition {
  const identity = lotIdentity(pair.articleId, pair.warehouseId, lotId);
  const found = positions.get(identity);

  if (found !== undefined) {
    return found;
  }

  const created: LotPosition = {
    identity,
    lotId,
    physical: new Quantity(0),
    reserved: new Quantity(0),
  };
  positions.set(identity, created);

  return created;
}

/** Las identidades que esta lectura toca: los lotes del par y la que no tiene lote. */
function positionsOf(
  pair: StockPair,
  stocks: readonly Stock[],
  reservations: readonly Reservation[],
): Map<string, LotPosition> {
  const positions = new Map<string, LotPosition>();
  positionOf(positions, pair, null);

  for (const stock of stocks) {
    const position = positionOf(positions, pair, stock.lotId);
    position.physical = position.physical.add(stock.quantity);
  }

  for (const reservation of reservations) {
    // La reserva que no nombra lote es «cualquiera» y no se imputa aca: va por el reparto FIFO.
    if (reservation.lotId === null) {
      continue;
    }

    const position = positionOf(positions, pair, reservation.lotId);
    position.reserved = position.reserved.add(reservation.quantity);
  }

  return positions;
}

/** Texto o nulo con el nulo primero, como el orden que declara la lectura de existencias. */
function compareNullFirst(left: string | null, right: string | null): number {
  if (left === right) {
    return 0;
  }

  if (left === null) {
    return -1;
  }

  if (right === null) {
    return 1;
  }

  return left < right ? -1 : 1;
}

/**
 * El orden del reparto: del lote mas viejo al mas nuevo.
 *
 * Un lote que el historial no tiene va despues de todos los que si —no puede probar que sea mas
 * viejo—, y entre los sin historial desempata el id para que dos corridas den el mismo orden. La
 * existencia sin lote desempata como el nulo: antes que cualquier lote, que es como la nombra el id.
 */
function compareByArrival(
  arrivals: ReadonlyMap<string, number>,
): (left: LotPosition, right: LotPosition) => number {
  return (left, right) => {
    const leftSeq = arrivals.get(left.identity);
    const rightSeq = arrivals.get(right.identity);

    if (leftSeq !== undefined && rightSeq !== undefined) {
      return leftSeq - rightSeq;
    }

    if (leftSeq !== undefined) {
      return -1;
    }

    if (rightSeq !== undefined) {
      return 1;
    }

    return compareNullFirst(left.lotId?.value ?? null, right.lotId?.value ?? null);
  };
}

/**
 * Reparte lo comprometido que no nombra lote: lote mas viejo primero, sin pasar lo que cada lote
 * tiene libre. Devuelve lo que no entra en ninguno, que es lo que el par debe ademas de lo imputado.
 */
function allocateByArrival(ordered: readonly LotPosition[], committed: Quantity): Quantity {
  let remaining = committed;

  for (const position of ordered) {
    if (remaining.isZero) {
      break;
    }

    // Lo que una reserva ya nombro de ese lote no esta libre: el FIFO reparte lo que sobra, o el lote
    // quedaria comprometido por encima de su fisica y el sobrante caeria en un lote mas nuevo.
    const free = Math.max(0, position.physical.value - position.reserved.value);
    const take = new Quantity(Math.min(free, remaining.value));
    position.reserved = position.reserved.add(take);
    remaining = remaining.subtract(take);
  }

  return remaining;
}

/**
 * La disponible de un par articulo + almacen, con su reparto por lote en el orden de ingreso.
 *
 * Es la pregunta de quien solo conoce el almacen —«si solo se da almacen descuenta por FIFO»—: el
 * total del par y, ademas, cuanto de ese total esta comprometido en cada lote. Es una clase aparte
 * de `AvailabilityQueries` porque necesita un tercer puerto —el orden de ingreso, que es del
 * historial— y la consulta aprobada no tiene por que recibirlo.
 *
 * Recibe los tres puertos y hace una sola lectura de cada uno; los totales se arman con el sumador
 * que ya existe y el disponible con `availableLevel`, asi el recorte en cero y la suma se escriben
 * una sola vez en el paquete.
 */
export class LotAvailabilityQueries {
  readonly #stocks: StockReader;
  readonly #reservations: ReservationReader;
  readonly #arrivals: LotArrivalReader;

  constructor(stocks: StockReader, reservations: ReservationReader, arrivals: LotArrivalReader) {
    this.#stocks = stocks;
    this.#reservations = reservations;
    this.#arrivals = arrivals;
  }

  /**
   * El reparto, en el orden de ingreso.
   *
   * Una reserva que nombra lote se imputa a **ese** lote, cruce la ubicacion que cruce: el lote es lo
   * que se eligio y la ubicacion no lo cambia. Lo comprometido que no nombra lote se reparte por
   * FIFO, con el tope de lo que cada lote tiene libre —su fisica menos lo que ya le imputo una
   * reserva con lote—; lo que no entra en ninguno sigue contando en el total del par y se informa
   * como la parte sin lote.
   *
   * La fisica de un lote suma sus ubicaciones: el reparto es entre lotes, y la ubicacion es donde
   * esta, no otra identidad que repartir.
   */
  async byPair(
    input: AvailabilityPairInput,
    options?: ReservationReadOptions,
  ): Promise<LotStockLevels> {
    // El par se arma una sola vez, antes de la primera lectura: el pedido de quien llama puede
    // cambiar mientras una lectura esta en vuelo y las tres tienen que hablar del mismo par.
    const pair = pairOf(input);
    const stocks = await this.#stocks.findByPairs([pair]);
    const reservations = await this.#reservations.findActiveFor([pair], options);

    const positions = positionsOf(pair, stocks, reservations);
    const keys: readonly LotArrivalKey[] = [...positions.values()].map((position) => ({
      articleId: pair.articleId,
      warehouseId: pair.warehouseId,
      lotId: position.lotId,
    }));
    const arrivals = await this.#arrivals.firstEntryOrder(keys);

    const ordered = [...positions.values()].sort(compareByArrival(arrivals));
    const committedWithoutLot = totalQuantity(
      reservations.filter((reservation) => reservation.lotId === null),
    );
    const spilled = allocateByArrival(ordered, committedWithoutLot);

    const withoutLot = positionOf(positions, pair, null);
    withoutLot.reserved = withoutLot.reserved.add(spilled);

    const physical = totalQuantity(stocks);
    const reserved = totalQuantity(reservations);

    return {
      physical,
      reserved,
      available: availableLevel(physical, reserved),
      lots: ordered
        .filter((position) => position.physical.value > 0 || position.reserved.value > 0)
        .map((position) => ({
          lotId: position.lotId,
          physical: position.physical,
          reserved: position.reserved,
          available: availableLevel(position.physical, position.reserved),
        })),
    };
  }
}
