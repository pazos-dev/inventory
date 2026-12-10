import type { CompanyId, Stock, StockPair, StockRepository } from '@pazos-dev/inventory-core';
import { pairIdentity, stockIdentity } from '@pazos-dev/inventory-core';

import { PgStockReader } from './pg-stock-reader.js';

const COLUMNS = '(company_id, article_id, warehouse_id, lot_id, location_id, quantity)';

// Seis parametros por fila contra el tope de 65535 de Postgres: se escribe por tandas y una
// reconstruccion grande no choca con el limite en vez de guardarse a medias.
const ROWS_PER_STATEMENT = 1000;

function placeholders(count: number): string {
  return Array.from({ length: count }, (_, index) => {
    const first = index * 6;
    return (
      `($${first + 1}, $${first + 2}, $${first + 3}, $${first + 4}, $${first + 5}, ` +
      `$${first + 6})`
    );
  }).join(', ');
}

/**
 * El indice unico de `stock` es `nulls not distinct` sobre esas cuatro columnas: el upsert lo
 * nombra tal cual y encuentra la fila aunque el lote o la ubicacion sean null, sin centinelas.
 */
function upsertSql(count: number): string {
  return (
    `insert into stock ${COLUMNS} values ${placeholders(count)} ` +
    'on conflict (company_id, article_id, warehouse_id, lot_id, location_id) ' +
    'do update set quantity = excluded.quantity'
  );
}

function valuesOf(company: CompanyId, stocks: readonly Stock[]): unknown[] {
  return stocks.flatMap((stock) => [
    company.value,
    stock.articleId.value,
    stock.warehouseId.value,
    stock.lotId?.value ?? null,
    stock.locationId?.value ?? null,
    stock.quantity.value,
  ]);
}

function distinctByIdentity(stocks: readonly Stock[]): readonly Stock[] {
  const byIdentity = new Map<string, Stock>();

  for (const stock of stocks) {
    byIdentity.set(stockIdentity(stock.articleId, stock), stock);
  }

  return [...byIdentity.values()];
}

/**
 * La clave del bloqueo lleva la empresa adelante: `ALM-1` y `ART-1` son el mismo par en dos empresas
 * y sus registros no tienen por que esperarse. La identidad del par se reusa tal cual, adentro de una
 * lista que la empresa encabeza, asi que dos empresas nunca caen en la misma clave.
 */
function lockKey(company: CompanyId, pair: StockPair): string {
  return JSON.stringify([company.value, pairIdentity(pair.articleId, pair.warehouseId)]);
}

/** La existencia es la proyeccion del historial: se escribe en lote y la reconstruccion la reemplaza. */
export class PgStockRepository extends PgStockReader implements StockRepository {
  /**
   * `pg_advisory_xact_lock` y no `select ... for update`: el bloqueo de fila no bloquea nada cuando la
   * fila todavia no existe, y dos registros creando la misma identidad nueva se cruzarian igual. La
   * clave es un hash estable del par —el mismo texto da el mismo entero en cualquier conexion de la
   * misma version del servidor— y una colision bloquea de mas, nunca de menos.
   *
   * Un statement por clave y en orden: el orden es lo que impide que dos registros que tocan los
   * mismos pares en distinto orden se esperen en circulo, y una lista de seleccion no promete en que
   * orden evalua sus expresiones. Los pares de un movimiento son uno, o dos en un traslado.
   */
  async lockByPairs(pairs: readonly StockPair[]): Promise<void> {
    return this.#writing(async (company) => {
      const keys = pairs.map((pair) => lockKey(company, pair));

      for (const key of [...new Set(keys)].sort()) {
        await this.session.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
      }
    });
  }

  async saveMany(stocks: readonly Stock[]): Promise<void> {
    // Un lote puede traer la misma identidad dos veces y un solo `insert ... on conflict` no puede
    // tocar la misma fila dos veces (Postgres responde 21000): se escribe una vez, con la ultima
    // cantidad, que es lo mismo que dejaria escribirlas en orden.
    const distinct = distinctByIdentity(stocks);

    return this.#writing(async (company) => {
      for (let start = 0; start < distinct.length; start += ROWS_PER_STATEMENT) {
        const batch = distinct.slice(start, start + ROWS_PER_STATEMENT);
        await this.session.query(upsertSql(batch.length), valuesOf(company, batch));
      }
    });
  }

  async replaceAll(stocks: readonly Stock[]): Promise<void> {
    // Lo que no viene en el lote no existe: es la unica forma de que el guardado y el historial
    // digan lo mismo. `transaction` se une a la que abrio quien llama, si la hay.
    const distinct = distinctByIdentity(stocks);

    const replace = async () => {
      const company = this.session.requireCompany();

      // El borrado alcanza solo a las filas de la empresa: la reconstruccion de una no reescribe las
      // demas, que ni siquiera ve.
      await this.session.query('delete from stock where company_id = $1', [company.value]);
      await this.saveMany(distinct);
    };

    // Dentro de la ventana exclusiva —la de la reconstruccion— la reescritura la hereda.
    if (this.session.exclusive) {
      await this.session.transaction(undefined, replace);
      return;
    }

    // Dentro de la transaccion de otro, que no la pidio: vuelve el bloqueo de tabla de siempre. Es la
    // garantia gruesa y no se pierde, aunque frene a las demas empresas mientras dura.
    if (this.session.inTransaction) {
      await this.session.transaction(undefined, async () => {
        await this.session.query('lock table stock in access exclusive mode');
        await replace();
      });
      return;
    }

    // Suelta: abre su propia ventana exclusiva de la empresa, que es lo que una reescritura necesita.
    await this.session.transaction(undefined, replace, true);
  }

  /**
   * Toda escritura de existencias pasa por aca: la ventana compartida de la empresa, una sola vez por
   * transaccion, y despues el trabajo.
   *
   * La ventana va antes de escribir y adentro de una transaccion —la del registro si la hay— porque un
   * bloqueo exclusivo no frena a quien no lo pide: sin la version compartida, la reconstruccion no
   * esperaria a este escritor y su existencia quedaria fuera de la proyeccion que reescribe. La
   * transaccion se abre aca y no en quien llama para que una escritura suelta tampoco se escape.
   */
  #writing<T>(work: (company: CompanyId) => Promise<T>): Promise<T> {
    return this.session.transaction(undefined, async () => work(this.session.requireCompany()));
  }
}
