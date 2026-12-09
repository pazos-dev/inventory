import type { Stock, StockPair, StockRepository } from '@pazos-dev/inventory-core';

import { PgStockReader } from './pg-stock-reader.js';

const COLUMNS = '(article_id, warehouse_id, lot_id, location_id, quantity)';

// Cinco parametros por fila contra el tope de 65535 de Postgres: se escribe por tandas y una
// reconstruccion grande no choca con el limite en vez de guardarse a medias.
const ROWS_PER_STATEMENT = 1000;

function placeholders(count: number): string {
  return Array.from({ length: count }, (_, index) => {
    const first = index * 5;
    return `($${first + 1}, $${first + 2}, $${first + 3}, $${first + 4}, $${first + 5})`;
  }).join(', ');
}

/**
 * El indice unico de `stock` es `nulls not distinct` sobre esas cuatro columnas: el upsert lo
 * nombra tal cual y encuentra la fila aunque el lote o la ubicacion sean null, sin centinelas.
 */
function upsertSql(count: number): string {
  return (
    `insert into stock ${COLUMNS} values ${placeholders(count)} ` +
    'on conflict (article_id, warehouse_id, lot_id, location_id) ' +
    'do update set quantity = excluded.quantity'
  );
}

function valuesOf(stocks: readonly Stock[]): unknown[] {
  return stocks.flatMap((stock) => [
    stock.articleId.value,
    stock.warehouseId.value,
    stock.lotId?.value ?? null,
    stock.locationId?.value ?? null,
    stock.quantity.value,
  ]);
}

/** La identidad de la existencia, con el lote y la ubicacion nulos adentro. */
function identityOf(stock: Stock): string {
  return JSON.stringify([
    stock.articleId.value,
    stock.warehouseId.value,
    stock.lotId?.value ?? null,
    stock.locationId?.value ?? null,
  ]);
}

/**
 * El par en un texto que no se puede confundir con otro: `JSON` escapa el separador, asi que
 * `[a|b, c]` y `[a, b|c]` no caen en la misma clave.
 */
function pairIdentityOf(pair: StockPair): string {
  return JSON.stringify([pair.articleId.value, pair.warehouseId.value]);
}

function distinctByIdentity(stocks: readonly Stock[]): readonly Stock[] {
  const byIdentity = new Map<string, Stock>();

  for (const stock of stocks) {
    byIdentity.set(identityOf(stock), stock);
  }

  return [...byIdentity.values()];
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
    for (const key of [...new Set(pairs.map(pairIdentityOf))].sort()) {
      await this.session.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    }
  }

  async saveMany(stocks: readonly Stock[]): Promise<void> {
    // Un lote puede traer la misma identidad dos veces y un solo `insert ... on conflict` no puede
    // tocar la misma fila dos veces (Postgres responde 21000): se escribe una vez, con la ultima
    // cantidad, que es lo mismo que dejaria escribirlas en orden.
    const distinct = distinctByIdentity(stocks);

    for (let start = 0; start < distinct.length; start += ROWS_PER_STATEMENT) {
      const batch = distinct.slice(start, start + ROWS_PER_STATEMENT);
      await this.session.query(upsertSql(batch.length), valuesOf(batch));
    }
  }

  async replaceAll(stocks: readonly Stock[]): Promise<void> {
    // Lo que no viene en el lote no existe: es la unica forma de que el guardado y el historial
    // digan lo mismo. `transaction` se une a la que abrio quien llama, si la hay.
    const distinct = distinctByIdentity(stocks);

    await this.session.transaction(undefined, async () => {
      // El bloqueo cierra la ventana entre el borrado y la escritura: sin el, una existencia que se
      // registre en el medio sobrevive a la reconstruccion y la proyeccion deja de ser una sola.
      await this.session.query('lock table stock in access exclusive mode');
      await this.session.query('delete from stock');
      await this.saveMany(distinct);
    });
  }
}
