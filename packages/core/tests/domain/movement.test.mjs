import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  ArticleIdError,
  LocationError,
  LocationId,
  LotId,
  LotIdError,
  MOVEMENT_REASONS,
  Movement,
  MovementError,
  MovementId,
  Quantity,
  WarehouseError,
  WarehouseId,
} from '../../dist/index.js';

const occurredAt = new Date('2026-01-15T10:00:00.000Z');

/** Lo observable de un efecto, en el orden en que el movimiento los deduce. */
function describeLocations(effects) {
  return effects.map((effect) => [
    effect.warehouseId.value,
    effect.direction,
    effect.locationId?.value ?? null,
  ]);
}

function describeEffects(effects) {
  return effects.map((effect) => [
    effect.warehouseId.value,
    effect.direction,
    effect.lotId?.value ?? null,
  ]);
}
const entering = {
  id: 'MOV-1',
  articleId: 'ART-1',
  originWarehouseId: null,
  destinationWarehouseId: ' WH-2 ',
  quantity: 10,
  occurredAt,
  reason: 'purchase',
};

/** Un movimiento de cada sentido, para probar el motivo contra la direccion que admite. */
const byDirection = {
  in: entering,
  out: { ...entering, originWarehouseId: 'WH-1', destinationWarehouseId: null },
  both: { ...entering, originWarehouseId: 'WH-1', destinationWarehouseId: 'WH-2' },
};

test('a movement is an object built from its dto', () => {
  const movement = new Movement(entering);

  assert.ok(movement instanceof Movement);
  assert.ok(movement.id instanceof MovementId);
  assert.ok(movement.articleId instanceof ArticleId);
  assert.ok(movement.destination instanceof WarehouseId);
  assert.ok(movement.quantity instanceof Quantity);
  assert.equal(movement.id.value, 'MOV-1');
  assert.equal(movement.articleId.value, 'ART-1');
  assert.equal(movement.origin, null);
  assert.equal(movement.destination.value, 'WH-2');
  assert.equal(movement.kind, 'inbound');
  assert.equal(movement.quantity.value, 10);
  assert.equal(movement.occurredAt, occurredAt);
  assert.ok(Object.isFrozen(movement));
});

test('the kind is deduced from the warehouses, not declared', () => {
  assert.equal(new Movement(entering).kind, 'inbound');
  assert.equal(
    new Movement({
      ...entering,
      reason: 'sale',
      originWarehouseId: 'WH-1',
      destinationWarehouseId: null,
    }).kind,
    'outbound',
  );
  assert.equal(
    new Movement({
      ...entering,
      reason: 'adjustment',
      originWarehouseId: 'WH-1',
      destinationWarehouseId: 'WH-2',
    }).kind,
    'transfer',
  );
});

test('an inbound movement affects only the destination, as an increase', () => {
  const { effects } = new Movement(entering);

  assert.equal(effects.length, 1);
  assert.ok(effects[0].warehouseId instanceof WarehouseId);
  assert.equal(effects[0].warehouseId.value, 'WH-2');
  assert.equal(effects[0].direction, 'in');
  assert.equal(effects[0].lotId, null);
  assert.ok(Object.isFrozen(effects));
});

test('an inbound movement with a lot affects the destination lot, not the stock without lot', () => {
  const { effects } = new Movement({ ...entering, destinationLotId: ' LOT-1 ' });

  assert.equal(effects.length, 1);
  assert.ok(effects[0].lotId instanceof LotId);
  assert.equal(effects[0].lotId.value, 'LOT-1');
  assert.equal(effects[0].direction, 'in');
});

test('an outbound movement affects only the origin lot', () => {
  const { effects } = new Movement({
    ...entering,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: null,
  });

  assert.deepEqual(describeEffects(effects), [['WH-1', 'out', 'LOT-1']]);
});

test('a transfer takes the origin lot for the out effect and the destination lot for the in effect', () => {
  const { effects } = new Movement({
    ...entering,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: 'WH-2',
    destinationLotId: 'LOT-2',
  });

  assert.deepEqual(describeEffects(effects), [
    ['WH-1', 'out', 'LOT-1'],
    ['WH-2', 'in', 'LOT-2'],
  ]);
});

test('a movement accepts no lot, one lot, or a lot on each side', () => {
  assert.equal(new Movement(entering).effects[0].lotId, null);
  assert.equal(
    new Movement({ ...entering, destinationLotId: null }).effects[0].lotId,
    null,
  );
  assert.equal(
    new Movement({ ...entering, destinationLotId: 'LOT-1' }).effects[0].lotId.value,
    'LOT-1',
  );
});

test('a movement rejects an invalid lot identity', () => {
  assert.throws(
    () => new Movement({ ...entering, destinationLotId: '  ' }),
    (error) => error instanceof LotIdError && error.name === 'InvalidLotIdError',
  );
  assert.throws(
    () =>
      new Movement({
        ...entering,
        reason: 'adjustment',
        originWarehouseId: 'WH-1',
        originLotId: '',
        destinationWarehouseId: 'WH-2',
      }),
    (error) => error instanceof LotIdError && error.name === 'InvalidLotIdError',
  );
});

test('an effect cannot be changed once the movement is built', () => {
  const { effects } = new Movement(entering);

  assert.ok(Object.isFrozen(effects[0]));
  assert.throws(() => {
    effects[0].direction = 'out';
  }, TypeError);
});

test('an outbound movement affects only the origin, as a decrease', () => {
  const { effects } = new Movement({
    ...entering,
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
  });

  assert.deepEqual(
    effects.map((effect) => [effect.warehouseId.value, effect.direction]),
    [['WH-1', 'out']],
  );
});

test('a transfer leaves the origin before entering the destination', () => {
  const { effects } = new Movement({
    ...entering,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: 'WH-2',
  });

  assert.deepEqual(describeEffects(effects), [
    ['WH-1', 'out', null],
    ['WH-2', 'in', null],
  ]);
});

test('an explicit kind sent in the dto is ignored', () => {
  const movement = new Movement({ ...entering, kind: 'outbound' });

  assert.equal(movement.kind, 'inbound');
});

test('a movement needs at least one warehouse', () => {
  assert.throws(
    () => new Movement({ ...entering, originWarehouseId: null, destinationWarehouseId: null }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementWarehousesError',
  );
});

test('a transfer to the same warehouse moves nothing', () => {
  assert.throws(
    () =>
      new Movement({
        ...entering,
        reason: 'adjustment',
        originWarehouseId: 'WH-1',
        destinationWarehouseId: ' WH-1 ',
      }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementSelfTransferError',
  );
});

test('a movement rejects a lot without its warehouse', () => {
  const rejects = (dto) =>
    assert.throws(
      () => new Movement({ ...entering, ...dto }),
      (error) => error instanceof MovementError && error.name === 'InvalidMovementWarehousesError',
    );

  // Destino sin almacen pero con lote: el lote no tiene donde aplicarse.
  rejects({
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    destinationLotId: 'LOT-2',
  });
  // Lote de origen sin almacen de origen, con destino valido.
  rejects({ originWarehouseId: null, originLotId: 'LOT-1', destinationWarehouseId: 'WH-1' });
});

test('a transfer between two lots of the same warehouse moves stock between them', () => {
  const movement = new Movement({
    ...entering,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    destinationWarehouseId: 'WH-1',
    destinationLotId: 'LOT-2',
  });

  assert.equal(movement.kind, 'transfer');
  assert.deepEqual(
    movement.effects.map((effect) => [
      effect.warehouseId.value,
      effect.lotId === null ? null : effect.lotId.value,
      effect.direction,
    ]),
    [
      ['WH-1', 'LOT-1', 'out'],
      ['WH-1', 'LOT-2', 'in'],
    ],
  );
});

test('the quantity is always positive and belongs to the movement', () => {
  assert.equal(new Movement({ ...entering, quantity: 1 }).quantity.value, 1);

  for (const quantity of [0, -1, 1.5, '10', null, Number.NaN]) {
    assert.throws(
      () => new Movement({ ...entering, quantity }),
      (error) => error instanceof MovementError && error.name === 'InvalidMovementQuantityError',
    );
  }
});

test('the occurred date is the business date and is not replaced', () => {
  const stored = new Date('2020-03-01T00:00:00.000Z');
  const movement = new Movement({ ...entering, occurredAt: stored });

  assert.equal(movement.occurredAt.getTime(), stored.getTime());
  assert.notEqual(movement.occurredAt.getTime(), Date.now());
  assert.throws(
    () => new Movement({ ...entering, occurredAt: new Date('not a date') }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementOccurredAtError',
  );
  assert.throws(
    () => new Movement({ ...entering, occurredAt: '2026-01-15' }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementOccurredAtError',
  );
});

test('a movement rejects invalid identities', () => {
  assert.throws(
    () => new Movement({ ...entering, id: ' ' }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementIdError',
  );
  assert.throws(
    () => new Movement({ ...entering, articleId: '' }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
  assert.throws(
    () => new Movement({ ...entering, destinationWarehouseId: '  ' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('two movements with the same identity are equal', () => {
  const movement = new Movement(entering);

  assert.equal(movement.equals(new Movement({ ...entering, quantity: 3 })), true);
  assert.equal(movement.equals(new Movement({ ...entering, id: 'MOV-2' })), false);
});

test('the reason vocabulary is frozen so nobody can change what the engine accepts', () => {
  assert.ok(Object.isFrozen(MOVEMENT_REASONS));
  assert.throws(() => {
    MOVEMENT_REASONS.push('gift');
  }, TypeError);
});

test('every listed reason is accepted for a direction it allows, and any other text is rejected', () => {
  const directions = {
    purchase: 'in',
    return: 'both',
    sale: 'out',
    repair: 'out',
    writeOff: 'out',
    adjustment: 'both',
  };

  assert.deepEqual([...MOVEMENT_REASONS].sort(), Object.keys(directions).sort());

  for (const [reason, direction] of Object.entries(directions)) {
    assert.equal(new Movement({ ...byDirection[direction], reason }).reason, reason);
  }

  for (const reason of ['', 'SALE', ' sale ', 'gift', null, undefined, 42]) {
    assert.throws(
      () => new Movement({ ...entering, reason }),
      (error) => error instanceof MovementError && error.name === 'InvalidMovementReasonError',
    );
  }
});

test('each reason only moves in the direction it allows', () => {
  const allowed = {
    purchase: ['in'],
    return: ['in', 'out', 'both'],
    sale: ['out'],
    repair: ['out'],
    writeOff: ['out'],
    adjustment: ['in', 'out', 'both'],
  };

  // Tabla completa: un motivo fuera de su direccion falla, y los que la admiten construyen igual.
  for (const [reason, directions] of Object.entries(allowed)) {
    for (const [direction, dto] of Object.entries(byDirection)) {
      const build = () => new Movement({ ...dto, reason });

      if (directions.includes(direction)) {
        assert.equal(build().reason, reason);
        continue;
      }

      assert.throws(
        build,
        (error) =>
          error instanceof MovementError && error.name === 'MovementReasonDirectionMismatchError',
      );
    }
  }
});

test('the reference is opaque text: absent is null, present is trimmed, blank is rejected', () => {
  assert.equal(new Movement(entering).reference, null);
  assert.equal(new Movement({ ...entering, reference: null }).reference, null);
  assert.equal(new Movement({ ...entering, reference: '  SALE-99  ' }).reference, 'SALE-99');
  assert.equal(new Movement({ ...entering, reference: 'SALE-99' }).reference, 'SALE-99');

  for (const reference of ['', '   ']) {
    assert.throws(
      () => new Movement({ ...entering, reference }),
      (error) => error instanceof MovementError && error.name === 'InvalidMovementReferenceError',
    );
  }
});

test('an effect carries the location of its own side', () => {
  const transfer = new Movement({
    ...entering,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLocationId: ' LOC-1 ',
    destinationWarehouseId: 'WH-2',
    destinationLocationId: 'LOC-2',
  });
  const inbound = new Movement({ ...entering, destinationLocationId: 'LOC-2' });

  assert.deepEqual(describeLocations(transfer.effects), [
    ['WH-1', 'out', 'LOC-1'],
    ['WH-2', 'in', 'LOC-2'],
  ]);
  assert.deepEqual(describeLocations(inbound.effects), [['WH-2', 'in', 'LOC-2']]);
});

test('a movement accepts no location, one location, or a location on each side', () => {
  assert.equal(new Movement(entering).effects[0].locationId, null);
  assert.equal(new Movement({ ...entering, destinationLocationId: null }).effects[0].locationId, null);
  assert.equal(
    new Movement({ ...entering, destinationLocationId: 'LOC-1' }).effects[0].locationId.value,
    'LOC-1',
  );
});

test('the movement exposes the location of each side', () => {
  const movement = new Movement({
    ...entering,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLocationId: 'LOC-1',
    destinationWarehouseId: 'WH-2',
    destinationLocationId: 'LOC-2',
  });

  assert.ok(movement.originLocation instanceof LocationId);
  assert.ok(movement.destinationLocation instanceof LocationId);
  assert.equal(movement.originLocation.value, 'LOC-1');
  assert.equal(movement.destinationLocation.value, 'LOC-2');
  assert.ok(Object.isFrozen(movement));
});

test('a movement rejects an invalid location identity', () => {
  assert.throws(
    () => new Movement({ ...entering, destinationLocationId: '  ' }),
    (error) => error instanceof LocationError && error.name === 'InvalidLocationIdError',
  );
  assert.throws(
    () =>
      new Movement({
        ...entering,
        reason: 'adjustment',
        originWarehouseId: 'WH-1',
        originLocationId: '',
        destinationWarehouseId: 'WH-2',
      }),
    (error) => error instanceof LocationError && error.name === 'InvalidLocationIdError',
  );
});

test('a movement rejects a location without its warehouse', () => {
  const rejects = (dto) =>
    assert.throws(
      () => new Movement({ ...entering, ...dto }),
      (error) => error instanceof MovementError && error.name === 'InvalidMovementWarehousesError',
    );

  // Destino sin almacen pero con ubicacion: la ubicacion no tiene donde aplicarse.
  rejects({
    reason: 'sale',
    originWarehouseId: 'WH-1',
    destinationWarehouseId: null,
    destinationLocationId: 'LOC-2',
  });
  // Ubicacion de origen sin almacen de origen, con destino valido.
  rejects({ originWarehouseId: null, originLocationId: 'LOC-1', destinationWarehouseId: 'WH-1' });
});

test('moving between two locations of the same warehouse is a movement', () => {
  const movement = new Movement({
    ...entering,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLocationId: 'LOC-1',
    destinationWarehouseId: 'WH-1',
    destinationLocationId: 'LOC-2',
  });

  assert.equal(movement.kind, 'transfer');
  assert.deepEqual(describeLocations(movement.effects), [
    ['WH-1', 'out', 'LOC-1'],
    ['WH-1', 'in', 'LOC-2'],
  ]);
});

test('a transfer to the same warehouse, lot and location moves nothing', () => {
  assert.throws(
    () =>
      new Movement({
        ...entering,
        reason: 'adjustment',
        originWarehouseId: 'WH-1',
        originLotId: 'LOT-1',
        originLocationId: 'LOC-1',
        destinationWarehouseId: ' WH-1 ',
        destinationLotId: 'LOT-1',
        destinationLocationId: ' LOC-1 ',
      }),
    (error) => error instanceof MovementError && error.name === 'InvalidMovementSelfTransferError',
  );
});

test('the self-transfer rule compares the whole identity: a different location is a movement', () => {
  const movement = new Movement({
    ...entering,
    reason: 'adjustment',
    originWarehouseId: 'WH-1',
    originLotId: 'LOT-1',
    originLocationId: 'LOC-1',
    destinationWarehouseId: 'WH-1',
    destinationLotId: 'LOT-1',
    destinationLocationId: 'LOC-2',
  });

  assert.equal(movement.kind, 'transfer');
});
