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

/** La existencia es la proyeccion del historial: se escribe en lote y la reconstruccion la reemplaza. */
export class PgStockRepository extends PgStockReader implements StockRepository {
  async saveMany(stocks: readonly Stock[]): Promise<void> {
    if (stocks.length === 0) {
      return;
    }

    await this.session.query(upsertSql(stocks.length), valuesOf(stocks));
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
