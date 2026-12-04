import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { WarehouseWriter } from '../application/warehouse/index.js';
import { Warehouse } from '../domain/warehouse/index.js';

/** Un adaptador nuevo y vacio por caso: los casos no comparten estado. */
export interface WarehouseWriterContractFactory {
  readonly createWriter: () => WarehouseWriter | Promise<WarehouseWriter>;
}

function sampleWarehouse(id: string, name: string): Warehouse {
  return new Warehouse({ id, name });
}

export function warehouseWriterContract({ createWriter }: WarehouseWriterContractFactory): void {
  test('warehouse writer reports a new warehouse as inserted', async () => {
    const writer = await createWriter();

    const insertion = await writer.insert(sampleWarehouse('WH-1', 'Centro'));

    equal(insertion.status, 'inserted');
  });

  test('warehouse writer reports a repeated id as idTaken with the stored warehouse', async () => {
    const writer = await createWriter();
    const stored = sampleWarehouse('WH-1', 'Centro');
    await writer.insert(stored);

    const insertion = await writer.insert(sampleWarehouse('WH-1', 'Norte'));

    ok(insertion.status === 'idTaken');
    equal(insertion.warehouse.id.value, stored.id.value);
    equal(insertion.warehouse.name, stored.name);
  });

  test('warehouse writer answers true for an existing warehouse even when the data matches', async () => {
    const writer = await createWriter();
    await writer.insert(sampleWarehouse('WH-1', 'Centro'));

    const answer = await writer.update(sampleWarehouse('WH-1', 'Centro'));

    equal(answer, true);
  });

  test('warehouse writer updates an existing warehouse and answers false for an unknown one', async () => {
    const writer = await createWriter();
    await writer.insert(sampleWarehouse('WH-1', 'Centro'));

    const updated = await writer.update(sampleWarehouse('WH-1', 'Norte'));
    const unknown = await writer.update(sampleWarehouse('WH-9', 'Sur'));

    equal(updated, true);
    equal(unknown, false);
  });

  test('warehouse writer deletes a warehouse once and answers false the second time', async () => {
    const writer = await createWriter();
    const warehouse = sampleWarehouse('WH-1', 'Centro');
    await writer.insert(warehouse);

    const deleted = await writer.delete(warehouse.id);
    const deletedAgain = await writer.delete(warehouse.id);

    equal(deleted, true);
    equal(deletedAgain, false);
  });
}
