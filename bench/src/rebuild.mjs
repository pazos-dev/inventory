import { StockRebuild } from '@pazos-dev/inventory-core';

/**
 * El tamano de pagina de la reconstruccion: la pagina del flujo, mil. No es el techo de los listados
 * (`PaginationRules.MAX_LIMIT`, 100) y tampoco se exporta por la superficie publica, asi que se copia
 * a mano igual que el SQL del modo `direct`: si el core lo cambia, la medicion deja de describir lo
 * que la reconstruccion pide.
 */
export const REBUILD_PAGE_SIZE = 1000;

/**
 * Una corrida en frio y dos de repeticion: alcanza para ver si la reconstruccion escala con el
 * historial o si la primera corrida paga algo que las demas no. Mas corridas de un millon de
 * movimientos son minutos de espera, no informacion nueva.
 */
export const REBUILD_RUNS = 3;

/**
 * El lector del adaptador envuelto para contar sus viajes.
 *
 * El punto de la medicion es cuantas veces la reconstruccion pide una pagina —`listAfter` desde que
 * pagina por keyset—, y contarlo adentro del motor seria cambiar el motor. El envoltorio delega todo
 * y cuenta una sola cosa; lo que mide el cronometro sigue siendo el adaptador real, la unidad de
 * trabajo real y el repositorio real.
 */
function countingReader(reader, counter) {
  return {
    findById: (id) => reader.findById(id),
    list: (query) => {
      counter.calls += 1;

      return reader.list(query);
    },
    listAfter: (after, limit) => {
      counter.calls += 1;

      return reader.listAfter(after, limit);
    },
    findByReference: (reference) => reader.findByReference(reference),
    findByArticle: (articleId, query) => reader.findByArticle(articleId, query),
  };
}

/**
 * Corre `StockRebuild.run` con los puertos del adaptador y devuelve una medicion por corrida.
 *
 * No pasa por el driver de carga: no es una llamada de peticion y respuesta que se repita hasta una
 * cuota, es una operacion de mantenimiento que lee el historial entero, reemplaza la proyeccion y
 * termina. Por eso se mide sola y se reporta aparte, sin percentiles: una corrida por vez, con su
 * tiempo de pared, sus paginas y lo que aplico.
 *
 * Las dependencias salen de la fachada, que ya viene armada con la empresa del bench: la
 * reconstruccion corre con el alcance normal del motor y no con una conexion de mantenimiento. Lo
 * unico que agrega el bench es el contador sobre el lector que traen —contar adentro del motor seria
 * cambiar el motor—.
 */
export async function measureRebuild({ db, runs = REBUILD_RUNS }) {
  const counter = { calls: 0 };
  const dependencies = db.stockRebuildDependencies();

  const results = [];

  for (let run = 0; run < runs; run += 1) {
    const before = counter.calls;
    const started = process.hrtime.bigint();
    const rebuilt = await StockRebuild.run({
      ...dependencies,
      movements: countingReader(dependencies.movements, counter),
    });
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

    results.push({
      elapsedMs,
      calls: counter.calls - before,
      movements: rebuilt.movements,
      stocks: rebuilt.stocks.length,
      rssBytes: process.memoryUsage().rss,
    });
  }

  return results;
}
