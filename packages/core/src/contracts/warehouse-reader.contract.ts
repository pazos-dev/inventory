import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { PageQuery } from '../application/shared/index.js';
import type { WarehouseReader } from '../application/warehouse/index.js';
import { Warehouse } from '../domain/warehouse/index.js';

/** `seed` trae exactamente tres almacenes y en un orden estable: los casos piden paginas de a dos. */
export interface WarehouseReaderContractFactory {
  readonly createReader: () => WarehouseReader | Promise<WarehouseReader>;
  readonly seed: readonly Warehouse[];
}

function sampleWarehouse(id: string): Warehouse {
  return new Warehouse({ id, name: `Almacen ${id}` });
}

function ids(warehouses: readonly Warehouse[]): readonly string[] {
  return warehouses.map((warehouse) => warehouse.id.value).sort();
}

function page(limit: number, offset: number): PageQuery {
  return { limit, offset };
}

export function warehouseReaderContract({ createReader, seed }: WarehouseReaderContractFactory): void {
  ok(seed.length === 3, 'the seed needs exactly three warehouses');
  const second = seed[1];
  ok(second !== undefined);

  test('warehouse reader finds a stored warehouse by id', async () => {
    const reader = await createReader();

    const found = await reader.findById(second.id);

    ok(found !== null);
    equal(found.id.value, second.id.value);
    equal(found.name, second.name);
  });

  test('warehouse reader answers null for an unknown id', async () => {
    const reader = await createReader();

    const found = await reader.findById(sampleWarehouse('WH-UNKNOWN').id);

    equal(found, null);
  });

  test('warehouse reader lists at most the requested limit and skips the offset', async () => {
    const reader = await createReader();

    const all = await reader.list(page(seed.length, 0));
    const head = await reader.list(page(2, 0));
    const tail = await reader.list(page(2, 2));

    equal(head.length, 2);
    equal(tail.length, 1);
    equal(ids([...head, ...tail]).join('|'), ids(all).join('|'));
    equal(new Set(ids([...head, ...tail])).size, seed.length);
  });

  test('warehouse reader never returns more warehouses than the limit', async () => {
    const reader = await createReader();

    const onlyOne = await reader.list(page(1, 0));

    equal(onlyOne.length, 1);
  });
}
