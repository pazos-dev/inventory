import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import { lotIdentity } from '../application/stock/index.js';
import type { LotArrivalKey, LotArrivalReader } from '../application/stock/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { LotId } from '../domain/stock/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

export interface LotArrivalReaderContractFactory {
  readonly createReader: () => LotArrivalReader | Promise<LotArrivalReader>;
  /**
   * Como deja el adaptador los ingresos ya registrados, en el orden del historial: una clave que se
   * repite son dos ingresos de la misma identidad, y el segundo no puede rejuvenecer al primero.
   */
  readonly seedEntries: (
    reader: LotArrivalReader,
    keys: readonly LotArrivalKey[],
  ) => Promise<void>;
}

const article = new ArticleId('ART-1');
const otherArticle = new ArticleId('ART-2');
const first = new WarehouseId('WH-1');
const second = new WarehouseId('WH-2');
const firstLot = new LotId('LOT-1');
const secondLot = new LotId('LOT-2');
const thirdLot = new LotId('LOT-3');

function key(articleId: ArticleId, warehouseId: WarehouseId, lotId: LotId | null): LotArrivalKey {
  return { articleId, warehouseId, lotId };
}

function identityOf(one: LotArrivalKey): string {
  return lotIdentity(one.articleId, one.warehouseId, one.lotId);
}

/**
 * La historia del sembrado, en el orden en que se registro: dos ingresos del mismo lote con ruido de
 * otro articulo y otro almacen en el medio, y un ingreso sin lote al final.
 *
 * El ruido no es decorativo: si el adaptador filtrara solo por lote, o por articulo y lote sin el
 * almacen, las respuestas se confundirian con las de una identidad que si tiene ingresos propios.
 */
function sampleEntries(): readonly LotArrivalKey[] {
  return [
    key(otherArticle, first, firstLot),
    key(article, second, firstLot),
    key(article, first, firstLot),
    key(article, first, secondLot),
    key(article, first, firstLot),
    key(article, first, thirdLot),
    key(article, first, null),
  ];
}

function seqOf(found: ReadonlyMap<string, number>, one: LotArrivalKey): number | undefined {
  return found.get(identityOf(one));
}

export function lotArrivalReaderContract({
  createReader,
  seedEntries,
}: LotArrivalReaderContractFactory): void {
  test('lot arrival reader answers the first ingress of an identity', async () => {
    const reader = await createReader();
    await seedEntries(reader, sampleEntries());

    const found = await reader.firstEntryOrder([key(article, first, firstLot)]);

    equal(found.size, 1);
    ok(found.has(identityOf(key(article, first, firstLot))));
    equal(typeof seqOf(found, key(article, first, firstLot)), 'number');
  });

  test('lot arrival reader answers several identities in one read, in the order they entered', async () => {
    const reader = await createReader();
    await seedEntries(reader, sampleEntries());
    const noiseOfArticle = key(otherArticle, first, firstLot);
    const noiseOfWarehouse = key(article, second, firstLot);
    const oldest = key(article, first, firstLot);
    const middle = key(article, first, secondLot);
    const newest = key(article, first, thirdLot);

    // Pedidas desordenadas: el orden de la respuesta no lo decide el orden del pedido.
    const found = await reader.firstEntryOrder([newest, oldest, noiseOfWarehouse, middle, noiseOfArticle]);
    const seqs = [noiseOfArticle, noiseOfWarehouse, oldest, middle, newest].map((one) =>
      seqOf(found, one),
    );

    let previous = Number.NEGATIVE_INFINITY;
    const increasing = seqs.every((seq) => {
      if (typeof seq !== 'number' || seq <= previous) {
        return false;
      }

      previous = seq;

      return true;
    });

    equal(found.size, 5);
    ok(
      increasing,
      `los ingresos no quedaron en el orden del historial: ${seqs.join(', ')}`,
    );
  });

  test('lot arrival reader leaves out the identities the history does not have', async () => {
    const reader = await createReader();
    await seedEntries(reader, sampleEntries());

    const found = await reader.firstEntryOrder([
      key(article, first, new LotId('LOT-UNKNOWN')),
      key(article, first, firstLot),
    ]);
    const nothing = await reader.firstEntryOrder([]);

    equal(found.size, 1);
    ok(found.has(identityOf(key(article, first, firstLot))));
    equal(nothing.size, 0);
  });

  test('lot arrival reader answers the earliest ingress when an identity entered several times', async () => {
    const reader = await createReader();
    await seedEntries(reader, sampleEntries());

    // El lote entro antes y despues que el otro: si la respuesta fuera la ultima, el orden se daria
    // vuelta y el reparto FIFO empezaria por el lote equivocado.
    const found = await reader.firstEntryOrder([
      key(article, first, firstLot),
      key(article, first, secondLot),
    ]);
    const earliest = seqOf(found, key(article, first, firstLot));
    const later = seqOf(found, key(article, first, secondLot));

    ok(earliest !== undefined && later !== undefined);
    ok(earliest < later, `el primer ingreso no gano: ${earliest} contra ${later}`);
  });

  test('lot arrival reader answers the ingress without a lot like any other identity', async () => {
    const reader = await createReader();
    await seedEntries(reader, sampleEntries());
    const withoutLot = key(article, first, null);
    const third = key(article, first, thirdLot);

    // El ingreso sin lote es el ultimo del historial: la respuesta no puede ser el de otro lote ni el
    // minimo del almacen.
    const found = await reader.firstEntryOrder([withoutLot, third]);

    equal(found.size, 2);
    ok(found.has(identityOf(withoutLot)));
    ok(seqOf(found, third) !== undefined && seqOf(found, withoutLot) !== undefined);
    ok(
      (seqOf(found, third) ?? 0) < (seqOf(found, withoutLot) ?? 0),
      'el ingreso sin lote no quedo despues del lote que entro antes',
    );
  });
}
