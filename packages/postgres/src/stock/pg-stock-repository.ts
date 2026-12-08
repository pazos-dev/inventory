import type { Stock, StockRepository } from '@pazos-dev/inventory-core';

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

function distinctByIdentity(stocks: readonly Stock[]): readonly Stock[] {
  const byIdentity = new Map<string, Stock>();

  for (const stock of stocks) {
    byIdentity.set(identityOf(stock), stock);
  }

  return [...byIdentity.values()];
}

/** La existencia es la proyeccion del historial: se escribe en lote y la reconstruccion la reemplaza. */
export class PgStockRepository extends PgStockReader implements StockRepository {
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
