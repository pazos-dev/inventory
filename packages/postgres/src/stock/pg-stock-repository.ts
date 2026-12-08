import type { Stock, StockRepository } from '@pazos-dev/inventory-core';

import { PgStockReader } from './pg-stock-reader.js';

const COLUMNS = '(article_id, warehouse_id, lot_id, location_id, quantity)';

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

    if (distinct.length === 0) {
      return;
    }

    await this.session.query(upsertSql(distinct.length), valuesOf(distinct));
  }

  async replaceAll(stocks: readonly Stock[]): Promise<void> {
    // Lo que no viene en el lote no existe: es la unica forma de que el guardado y el historial
    // digan lo mismo. `transaction` se une a la que abrio quien llama, si la hay.
    await this.session.transaction(undefined, async () => {
      await this.session.query('delete from stock');
      await this.saveMany(stocks);
    });
  }
}
