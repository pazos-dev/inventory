import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { LocationWriter } from '../application/location/index.js';
import { Location } from '../domain/location/index.js';

/** Un adaptador nuevo y vacio por caso: los casos no comparten estado. */
export interface LocationWriterContractFactory {
  readonly createWriter: () => LocationWriter | Promise<LocationWriter>;
}

function sampleLocation(id: string, segments: readonly string[]): Location {
  return new Location({ id, warehouseId: 'WH-1', segments });
}

export function locationWriterContract({ createWriter }: LocationWriterContractFactory): void {
  test('location writer reports a new location as inserted', async () => {
    const writer = await createWriter();

    const insertion = await writer.insert(sampleLocation('LOC-1', ['E', 'A', '1']));

    equal(insertion.status, 'inserted');
  });

  test('location writer reports a repeated id as idTaken with the stored location', async () => {
    const writer = await createWriter();
    const stored = sampleLocation('LOC-1', ['E', 'A', '1']);
    await writer.insert(stored);

    const insertion = await writer.insert(sampleLocation('LOC-1', ['E', 'B', '2']));

    ok(insertion.status === 'idTaken');
    equal(insertion.location.id.value, stored.id.value);
    equal(insertion.location.code, stored.code);
  });

  test('location writer answers true for an existing location even when the form matches', async () => {
    const writer = await createWriter();
    await writer.insert(sampleLocation('LOC-1', ['E', 'A', '1']));

    const answer = await writer.update(sampleLocation('LOC-1', ['E', 'A', '1']));

    equal(answer, true);
  });

  test('location writer updates an existing location and answers false for an unknown one', async () => {
    const writer = await createWriter();
    await writer.insert(sampleLocation('LOC-1', ['E', 'A', '1']));

    const updated = await writer.update(sampleLocation('LOC-1', ['E', 'A', '2']));
    const unknown = await writer.update(sampleLocation('LOC-9', ['E', 'A', '9']));

    equal(updated, true);
    equal(unknown, false);
  });

  test('location writer deletes a location once and leaves it gone', async () => {
    const writer = await createWriter();
    const stored = sampleLocation('LOC-1', ['E', 'A', '1']);
    await writer.insert(stored);

    const deleted = await writer.delete(stored.id);
    const deletedAgain = await writer.delete(stored.id);
    // Borrada de verdad: una escritura posterior tampoco la encuentra.
    const updated = await writer.update(sampleLocation('LOC-1', ['E', 'A', '2']));

    equal(deleted, true);
    equal(deletedAgain, false);
    equal(updated, false);
  });
}
