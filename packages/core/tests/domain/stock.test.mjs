import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ArticleId,
  ArticleIdError,
  LocationError,
  LocationId,
  LotId,
  LotIdError,
  Quantity,
  Stock,
  StockError,
  WarehouseError,
  WarehouseId,
} from '../../dist/index.js';

const dto = { articleId: 'ART-1', warehouseId: ' WH-1 ', quantity: 10 };

test('a stock is an object built from its dto', () => {
  const stock = new Stock(dto);

  assert.ok(stock instanceof Stock);
  assert.ok(stock.articleId instanceof ArticleId);
  assert.ok(stock.warehouseId instanceof WarehouseId);
  assert.ok(stock.quantity instanceof Quantity);
  assert.equal(stock.articleId.value, 'ART-1');
  assert.equal(stock.warehouseId.value, 'WH-1');
  assert.equal(stock.quantity.value, 10);
  assert.equal(stock.isEmpty, false);
  assert.ok(Object.isFrozen(stock));
});

test('a stock does not carry the update timestamp: persistence owns it', () => {
  const stock = new Stock(dto);

  assert.equal('updatedAt' in stock, false);
});

test('a stock identifies one article inside one warehouse', () => {
  const stock = new Stock(dto);

  assert.equal(stock.equals(new Stock({ ...dto, quantity: 3 })), true);
  assert.equal(stock.equals(new Stock({ ...dto, warehouseId: 'WH-2' })), false);
  assert.equal(stock.equals(new Stock({ ...dto, articleId: 'ART-2' })), false);
});

test('increasing a stock takes only the quantity', () => {
  const stock = new Stock(dto);
  const increased = stock.increase(new Quantity(5));

  assert.equal(increased.quantity.value, 15);
  assert.equal(stock.quantity.value, 10);
  assert.notEqual(increased, stock);
  assert.ok(Object.isFrozen(increased));
});

test('decreasing a stock takes only the quantity and can reach zero', () => {
  const stock = new Stock(dto);

  assert.equal(stock.decrease(new Quantity(4)).quantity.value, 6);
  assert.equal(stock.decrease(new Quantity(10)).isEmpty, true);
});

test('a stock carries its lot', () => {
  const stock = new Stock({ ...dto, lotId: ' LOT-1 ' });

  assert.ok(stock.lotId instanceof LotId);
  assert.equal(stock.lotId.value, 'LOT-1');
  assert.ok(Object.isFrozen(stock));
});

test('a stock without a lot is a stock with no lot, not an error', () => {
  assert.equal(new Stock(dto).lotId, null);
  assert.equal(new Stock({ ...dto, lotId: null }).lotId, null);
  assert.equal(new Stock({ ...dto, lotId: undefined }).lotId, null);
});

test('two stocks of the same article and warehouse with different lots are different stocks', () => {
  const first = new Stock({ ...dto, lotId: 'LOT-1' });
  const second = new Stock({ ...dto, lotId: 'LOT-2' });
  const again = new Stock({ ...dto, lotId: ' LOT-1 ', quantity: 2 });

  assert.equal(first.equals(second), false);
  assert.equal(first.equals(again), true);
});

test('a stock with no lot and a stock with a lot are different stocks', () => {
  const withoutLot = new Stock(dto);
  const withLot = new Stock({ ...dto, lotId: 'LOT-1' });

  assert.equal(withoutLot.equals(withLot), false);
  assert.equal(withLot.equals(withoutLot), false);
});

test('growing and shrinking a stock keeps its lot', () => {
  const stock = new Stock({ ...dto, lotId: 'LOT-1' });

  assert.equal(stock.increase(new Quantity(5)).lotId.value, 'LOT-1');
  assert.equal(stock.decrease(new Quantity(4)).lotId.value, 'LOT-1');
  assert.equal(stock.increase(new Quantity(5)).equals(stock), true);
});

test('a lot id compares by value and prints as text', () => {
  const lot = new LotId(' LOT-1 ');

  assert.equal(lot.value, 'LOT-1');
  assert.equal(lot.equals(new LotId('LOT-1')), true);
  assert.equal(lot.equals(new LotId('LOT-2')), false);
  assert.equal(lot.toString(), 'LOT-1');
  assert.ok(Object.isFrozen(lot));
});

test('a lot id rejects empty text', () => {
  for (const value of ['', '   ', null, undefined, 7]) {
    assert.throws(
      () => new LotId(value),
      (error) => error instanceof LotIdError && error.name === 'InvalidLotIdError',
    );
  }
});

test('a stock rejects an invalid lot identity', () => {
  assert.throws(
    () => new Stock({ ...dto, lotId: '  ' }),
    (error) => error instanceof LotIdError && error.name === 'InvalidLotIdError',
  );
});

test('a zero stock is born at zero with the identity of its arguments', () => {
  const stock = Stock.zero(new ArticleId(' ART-1 '), new WarehouseId(' WH-2 '), null, null);
  const withLot = Stock.zero(
    new ArticleId('ART-1'),
    new WarehouseId('WH-2'),
    new LotId('LOT-1'),
    null,
  );

  assert.ok(stock instanceof Stock);
  assert.equal(stock.articleId.value, 'ART-1');
  assert.equal(stock.warehouseId.value, 'WH-2');
  assert.equal(stock.quantity.value, 0);
  assert.equal(stock.lotId, null);
  assert.equal(stock.isEmpty, true);
  assert.ok(Object.isFrozen(stock));
  assert.equal(stock.equals(new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', quantity: 0 })), true);
  assert.equal(withLot.lotId.value, 'LOT-1');
  assert.equal(withLot.equals(stock), false);
});

test('a zero stock grows and shrinks like any other stock', () => {
  const stock = Stock.zero(new ArticleId('ART-1'), new WarehouseId('WH-2'), null, null);

  assert.equal(stock.increase(new Quantity(7)).quantity.value, 7);
  assert.equal(stock.decrease(new Quantity(0)).isEmpty, true);
  assert.equal(stock.quantity.value, 0);
});

test('a stock rejects an invalid article identity', () => {
  assert.throws(
    () => new Stock({ ...dto, articleId: '  ' }),
    (error) => error instanceof ArticleIdError && error.name === 'InvalidArticleIdError',
  );
});

test('a stock rejects an invalid warehouse identity', () => {
  assert.throws(
    () => new Stock({ ...dto, warehouseId: '' }),
    (error) => error instanceof WarehouseError && error.name === 'InvalidWarehouseIdError',
  );
});

test('a stock carries its location', () => {
  const stock = new Stock({ ...dto, locationId: ' LOC-1 ' });

  assert.ok(stock.locationId instanceof LocationId);
  assert.equal(stock.locationId.value, 'LOC-1');
  assert.ok(Object.isFrozen(stock));
});

test('a stock without a location is a stock with no location, not an error', () => {
  assert.equal(new Stock(dto).locationId, null);
  assert.equal(new Stock({ ...dto, locationId: null }).locationId, null);
  assert.equal(new Stock({ ...dto, locationId: undefined }).locationId, null);
});

test('two stocks of the same article, warehouse and lot with different locations are different stocks', () => {
  const first = new Stock({ ...dto, lotId: 'LOT-1', locationId: 'LOC-1' });
  const second = new Stock({ ...dto, lotId: 'LOT-1', locationId: 'LOC-2' });
  const again = new Stock({ ...dto, lotId: 'LOT-1', locationId: ' LOC-1 ', quantity: 2 });

  assert.equal(first.equals(second), false);
  assert.equal(second.equals(first), false);
  assert.equal(first.equals(again), true);
});

test('a stock with no location and a stock with a location are different stocks', () => {
  const withoutLocation = new Stock(dto);
  const located = new Stock({ ...dto, locationId: 'LOC-1' });

  assert.equal(withoutLocation.equals(located), false);
  assert.equal(located.equals(withoutLocation), false);
  assert.equal(withoutLocation.equals(new Stock({ ...dto, quantity: 3 })), true);
});

test('growing and shrinking a stock keeps its location', () => {
  const stock = new Stock({ ...dto, locationId: 'LOC-1' });

  assert.equal(stock.increase(new Quantity(5)).locationId.value, 'LOC-1');
  assert.equal(stock.decrease(new Quantity(4)).locationId.value, 'LOC-1');
  assert.equal(stock.increase(new Quantity(5)).equals(stock), true);
});

test('a stock rejects an invalid location identity', () => {
  assert.throws(
    () => new Stock({ ...dto, locationId: '  ' }),
    (error) => error instanceof LocationError && error.name === 'InvalidLocationIdError',
  );
});

test('a zero stock is born with the location it is given', () => {
  const located = Stock.zero(
    new ArticleId('ART-1'),
    new WarehouseId('WH-2'),
    null,
    new LocationId('LOC-1'),
  );
  const unlocated = Stock.zero(new ArticleId('ART-1'), new WarehouseId('WH-2'), null, null);

  assert.ok(located.locationId instanceof LocationId);
  assert.equal(located.locationId.value, 'LOC-1');
  assert.equal(unlocated.locationId, null);
  assert.equal(located.equals(unlocated), false);
  assert.equal(
    located.equals(
      new Stock({ articleId: 'ART-1', warehouseId: 'WH-2', locationId: 'LOC-1', quantity: 0 }),
    ),
    true,
  );
});

test('a stock starts at version zero, and so does a zero stock', () => {
  const built = new Stock(dto);
  const zero = Stock.zero(new ArticleId('ART-1'), new WarehouseId('WH-1'), null, null);

  assert.equal(built.version, 0);
  assert.equal(zero.version, 0);
});

test('increasing and decreasing carry the version the row will have, not the one it has', () => {
  const stored = new Stock({ ...dto, version: 3 });

  const increased = stored.increase(new Quantity(5));
  const decreased = stored.decrease(new Quantity(4));

  // La existencia leida conserva su version: escribir es lo que mueve el contador, no leer.
  assert.equal(stored.version, 3);
  assert.equal(increased.version, 4);
  assert.equal(decreased.version, 4);
  assert.ok(Object.isFrozen(increased));
  assert.ok(Object.isFrozen(decreased));
});

test('a stock rejects a version that cannot be a counter', () => {
  for (const version of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '3']) {
    assert.throws(
      () => new Stock({ ...dto, version }),
      (error) => error instanceof StockError && error.name === 'InvalidStockVersionError',
    );
  }

  // Ausente es cero, que es la version de la identidad que todavia no tiene fila.
  assert.equal(new Stock({ ...dto, version: null }).version, 0);
  assert.equal(new Stock({ ...dto, version: undefined }).version, 0);
});
