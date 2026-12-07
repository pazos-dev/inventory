import assert from 'node:assert/strict';
import test from 'node:test';

import * as inventory from '../dist/index.js';

test('the package exposes exactly the intended public surface', () => {
  assert.deepEqual(Object.keys(inventory).sort(), [
    'ApplicationError',
    'ArticleId',
    'ArticleIdError',
    'DomainError',
    'Location',
    'LocationCommands',
    'LocationError',
    'LocationId',
    'LocationInUseError',
    'LocationQueries',
    'LotId',
    'LotIdError',
    'MOVEMENT_REASONS',
    'Movement',
    'MovementCommands',
    'MovementError',
    'MovementId',
    'MovementQueries',
    'PaginationError',
    'Quantity',
    'QuantityError',
    'Stock',
    'StockError',
    'StockMinimum',
    'StockMinimumCommands',
    'StockMinimumQueries',
    'StockQueries',
    'StockRebuild',
    'StockRebuildError',
    'Warehouse',
    'WarehouseCommands',
    'WarehouseError',
    'WarehouseId',
    'WarehouseQueries',
  ]);
});
