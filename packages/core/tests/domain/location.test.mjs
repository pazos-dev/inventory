import assert from 'node:assert/strict';
import test from 'node:test';

import { Location, LocationError, LocationId } from '../../dist/index.js';

const dto = { id: ' LOC-1 ', warehouseId: ' WH-1 ', segments: [' E ', 'A', '3'] };

test('a location is built from its dto with the derived code', () => {
  // El dto no acepta un codigo: si viniera uno, la forma de los segmentos manda.
  const location = new Location({ ...dto, code: 'X-Y' });

  assert.ok(location instanceof Location);
  assert.ok(location.id instanceof LocationId);
  assert.equal(location.id.value, 'LOC-1');
  assert.equal(location.warehouseId.value, 'WH-1');
  assert.deepEqual(location.segments, ['E', 'A', '3']);
  assert.equal(location.code, 'E-A-3');
});

test('a location and its identity are frozen', () => {
  const location = new Location(dto);

  assert.ok(Object.isFrozen(location));
  assert.ok(Object.isFrozen(location.id));
  assert.ok(Object.isFrozen(location.segments));
  assert.throws(() => {
    location.code = 'Z-9';
  }, TypeError);
  assert.throws(() => {
    location.segments.push('9');
  }, TypeError);
});

test('two locations with the same identity are equal', () => {
  const location = new Location(dto);

  assert.equal(location.equals(new Location({ ...dto, segments: ['E', 'B', '1'] })), true);
  assert.equal(location.equals(new Location({ ...dto, id: 'LOC-2' })), false);
});

test('a location trims every segment and keeps the inner text', () => {
  const location = new Location({ ...dto, segments: ['  Estante A ', 'Nivel 3'] });

  assert.deepEqual(location.segments, ['Estante A', 'Nivel 3']);
  assert.equal(location.code, 'Estante A-Nivel 3');
});

test('a location accepts one segment and four, the boundaries of the form', () => {
  assert.equal(new Location({ ...dto, segments: ['E'] }).code, 'E');
  assert.equal(new Location({ ...dto, segments: ['E', 'A', '3', '2'] }).code, 'E-A-3-2');
});

test('a location rejects a segment containing the separator', () => {
  assert.throws(
    () => new Location({ ...dto, segments: ['E', 'A-3'] }),
    (error) =>
      error instanceof LocationError &&
      error.name === 'LocationSegmentSeparatorError' &&
      error.message === 'location segments cannot contain the separator "-"',
  );
});

test('a location rejects an empty form', () => {
  for (const segments of [[], ['E', '  '], ['E', 3]]) {
    assert.throws(
      () => new Location({ ...dto, segments }),
      (error) =>
        error instanceof LocationError &&
        error.name === 'EmptyLocationSegmentsError' &&
        error.message === 'location segments must be a non-empty list of non-empty strings',
    );
  }
});

test('a location rejects a dto without its segments', () => {
  assert.throws(
    () => new Location({ id: 'LOC-1', warehouseId: 'WH-1' }),
    (error) => error instanceof LocationError && error.name === 'EmptyLocationSegmentsError',
  );
});

test('a location rejects more than four segments', () => {
  assert.throws(
    () => new Location({ ...dto, segments: ['E', 'A', '3', '2', '1'] }),
    (error) =>
      error instanceof LocationError &&
      error.name === 'TooManyLocationSegmentsError' &&
      error.message === 'location cannot have more than 4 segments',
  );
});

test('a location rejects an invalid identity with the id error', () => {
  assert.throws(
    () => new Location({ ...dto, id: ' ' }),
    (error) =>
      error instanceof LocationError &&
      error.name === 'InvalidLocationIdError' &&
      error.message === 'location id must be a non-empty string',
  );
});

test('a location rejects an invalid warehouse with the warehouse id error', () => {
  assert.throws(
    () => new Location({ ...dto, warehouseId: '' }),
    (error) => error.name === 'InvalidWarehouseIdError',
  );
});

test('a location id compares by value and prints as text', () => {
  const id = new LocationId(' LOC-1 ');

  assert.equal(id.value, 'LOC-1');
  assert.equal(id.equals(new LocationId('LOC-1')), true);
  assert.equal(id.equals(new LocationId('LOC-2')), false);
  assert.equal(id.toString(), 'LOC-1');
});

test('a sparse segment list is rejected instead of skipping the empty hole', () => {
  const sparse = ['E', , '3'];

  assert.throws(
    () => new Location({ id: 'LOC-1', warehouseId: 'WH-1', segments: sparse }),
    (error) => error instanceof LocationError && error.name === 'EmptyLocationSegmentsError',
  );
});
