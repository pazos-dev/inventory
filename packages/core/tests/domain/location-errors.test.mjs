import assert from 'node:assert/strict';
import test from 'node:test';

import { DomainError, Location, LocationError, WarehouseError } from '../../dist/index.js';

const dto = { id: 'LOC-1', warehouseId: 'WH-1', segments: ['E', 'A', '3'] };

test('a location error is also a domain error', () => {
  let thrown;

  try {
    new Location({ ...dto, segments: ['E', 'A-3'] });
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown instanceof LocationError);
  assert.ok(thrown instanceof DomainError);
  assert.ok(thrown instanceof Error);
  assert.equal(thrown.name, 'LocationSegmentSeparatorError');
});

test('a location error is not a warehouse error', () => {
  assert.throws(
    () => new Location({ ...dto, segments: [] }),
    (error) => error instanceof LocationError && !(error instanceof WarehouseError),
  );
});

test('catching the domain error catches the location error', () => {
  assert.throws(
    () => new Location({ ...dto, segments: ['E', '', '3'] }),
    (error) => error instanceof DomainError && /segments/.test(error.message),
  );
});
