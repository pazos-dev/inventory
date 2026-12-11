import type { LotArrivalKey, LotArrivalReader } from '@pazos-dev/inventory-core';
import { ArticleId, LotId, WarehouseId, lotIdentity } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

/**
 * Fila del agregado: la identidad que entro y el numero de secuencia de su primer ingreso.
 *
 * `min(recorded_seq)` es un `bigint` y `pg` lo entrega como texto, asi que la secuencia se convierte
 * a numero al armar la respuesta: el orden de ingreso no llega ni cerca del limite de un entero
 * seguro en la vida de un inventario.
 */
type LotArrivalRow = {
  article_id: string;
  destination_warehouse_id: string;
  destination_lot_id: string | null;
  first_seq: string;
};

/**
 * El primer ingreso de cada lote al almacen, leido del historial de movimientos.
 *
 * Un ingreso es un movimiento con almacen de destino, sea una entrada o el lado de llegada de un
 * traslado: lo que el inventario sabe es que el lote llego, no por que. El lote de destino es parte
 * de la identidad y se compara con `is not distinct from`, porque `destination_lot_id` nulo es la
 * existencia sin lote y `null = null` seria desconocido.
 *
 * El orden es el de `recorded_seq` y no el de `occurred_at`: la fecha del negocio puede llegar
 * desordenada, la secuencia es el orden en que los hechos se aceptaron.
 */
export class PgLotArrivalReader implements LotArrivalReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async firstEntryOrder(keys: readonly LotArrivalKey[]): Promise<ReadonlyMap<string, number>> {
    if (keys.length === 0) {
      return new Map();
    }

    const company = this.#session.requireCompany();

    // Las identidades pedidas viajan como tres listas paralelas y se cruzan contra el historial con
    // `is not distinct from` para no perder el ingreso sin lote. El articulo y el almacen van ademas
    // como predicado suelto y no solo adentro del `on`: es el predicado guia con el que el indice
    // `movement_lot_arrival` entra, y no cambia el resultado —toda fila que satisface el cruce tiene
    // esas dos columnas iguales a las de alguna clave pedida—.
    const { rows } = await this.#session.query<LotArrivalRow>(
      `select movement.article_id,
              movement.destination_warehouse_id,
              movement.destination_lot_id,
              min(movement.recorded_seq) as first_seq
         from movement
         join unnest($2::text[], $3::text[], $4::text[])
           as asked (article_id, warehouse_id, lot_id)
           on asked.article_id = movement.article_id
          and asked.warehouse_id = movement.destination_warehouse_id
          and asked.lot_id is not distinct from movement.destination_lot_id
        where movement.company_id = $1
          and movement.article_id = any($2::text[])
          and movement.destination_warehouse_id = any($3::text[])
        group by movement.article_id, movement.destination_warehouse_id, movement.destination_lot_id`,
      [
        company.value,
        keys.map((key) => key.articleId.value),
        keys.map((key) => key.warehouseId.value),
        keys.map((key) => key.lotId?.value ?? null),
      ],
    );

    return new Map(
      rows.map((row): [string, number] => [
        lotIdentity(
          new ArticleId(row.article_id),
          new WarehouseId(row.destination_warehouse_id),
          row.destination_lot_id === null ? null : new LotId(row.destination_lot_id),
        ),
        Number(row.first_seq),
      ]),
    );
  }
}
