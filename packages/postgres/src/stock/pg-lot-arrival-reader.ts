import type { LotArrivalKey, LotArrivalReader } from '@pazos-dev/inventory-core';
import { ArticleId, LotId, WarehouseId, lotIdentity } from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';

/**
 * Fila del agregado: la identidad que entro y el numero de secuencia de su primer ingreso.
 *
 * `min(recorded_seq)` es un `bigint` y `pg` lo entrega como texto, asi que la secuencia se convierte
 * a numero al armar la respuesta: el orden de ingreso no llega ni cerca del limite de un entero
 * seguro en la vida de un inventario. La identidad que nunca entro no tiene primer ingreso y llega
 * como nulo; se responde por ausencia.
 */
type LotArrivalRow = {
  article_id: string;
  destination_warehouse_id: string;
  destination_lot_id: string | null;
  first_seq: string | null;
};

/** Las dos ramas de la identidad del lote: la que tiene lote y la que es la existencia sin lote. */
export type LotBranch = 'withLot' | 'withoutLot';

function firstEntrySql(lotPredicate: string): string {
  return `select asked.article_id,
              asked.warehouse_id as destination_warehouse_id,
              asked.lot_id as destination_lot_id,
              (select min(movement.recorded_seq)
                 from movement
                where movement.company_id = $1
                  and movement.article_id = asked.article_id
                  and movement.destination_warehouse_id = asked.warehouse_id
                  and ${lotPredicate}) as first_seq
         from unnest($2::text[], $3::text[], $4::text[])
           as asked (article_id, warehouse_id, lot_id)`;
}

/**
 * La consulta de cada rama, con su predicado del lote ya escrito.
 *
 * Se publica por dos razones: el predicado es parte de la consulta y no un texto que un llamador
 * pueda cambiar, y el banco de pruebas pide el plan de **esta** consulta en vez de una copia que
 * podria dejar de ser la que el adaptador ejecuta.
 *
 * El lote se compara con igualdad y el caso sin lote va por separado, que no es un detalle de estilo:
 * `is not distinct from` no sirve como prefijo de `movement_lot_arrival`, y con un cruce contra
 * `unnest` el planificador degrada el agregado a recorrer el historial entero de la empresa. Medido
 * con un millon de movimientos y quinientos lotes repartidos en el historial: 305 s con el cruce y
 * entre 22 y 53 ms de mediana con estas dos consultas, segun la carga de la maquina.
 */
export const FIRST_ENTRY_ORDER_SQL: Readonly<Record<LotBranch, string>> = Object.freeze({
  withLot: firstEntrySql('movement.destination_lot_id = asked.lot_id'),
  withoutLot: firstEntrySql('movement.destination_lot_id is null'),
});

/**
 * El primer ingreso de cada lote al almacen, leido del historial de movimientos.
 *
 * Un ingreso es un movimiento con almacen de destino, sea una entrada o el lado de llegada de un
 * traslado: lo que el inventario sabe es que el lote llego, no por que. El lote de destino es parte
 * de la identidad, y el caso sin lote —la existencia que no tiene lote— es una identidad mas.
 *
 * El orden es el de `recorded_seq` y no el de `occurred_at`: la fecha del negocio puede llegar
 * desordenada, la secuencia es el orden en que los hechos se aceptaron.
 */
export class PgLotArrivalReader implements LotArrivalReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  /**
   * El primer ingreso de las identidades de una rama.
   *
   * Una consulta correlacionada y no un cruce con `unnest`: el `min(recorded_seq)` de una identidad
   * es la primera entrada de su tramo en `movement_lot_arrival`, y asi el planificador lo resuelve
   * con un recorrido de indice por clave en vez de ordenar el historial de la empresa entero.
   */
  async #firstEntryOf(
    keys: readonly LotArrivalKey[],
    branch: LotBranch,
  ): Promise<readonly LotArrivalRow[]> {
    if (keys.length === 0) {
      return [];
    }

    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<LotArrivalRow>(FIRST_ENTRY_ORDER_SQL[branch], [
      company.value,
      keys.map((key) => key.articleId.value),
      keys.map((key) => key.warehouseId.value),
      keys.map((key) => key.lotId?.value ?? null),
    ]);

    return rows.filter((row) => row.first_seq !== null);
  }

  async firstEntryOrder(keys: readonly LotArrivalKey[]): Promise<ReadonlyMap<string, number>> {
    if (keys.length === 0) {
      return new Map();
    }

    // Las dos ramas se arman antes de la primera consulta: quien llama puede cambiar su pedido
    // mientras una lectura esta en vuelo, y las dos ramas tienen que hablar de la misma foto.
    const withLot = keys.filter((key) => key.lotId !== null);
    const withoutLot = keys.filter((key) => key.lotId === null);
    const rows = [
      ...(await this.#firstEntryOf(withLot, 'withLot')),
      ...(await this.#firstEntryOf(withoutLot, 'withoutLot')),
    ];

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
