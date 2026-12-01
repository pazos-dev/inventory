import assert from 'node:assert/strict';
import test from 'node:test';

import * as inventory from '../dist/index.js';

test('the package exposes exactly the intended public surface', () => {
  assert.deepEqual(Object.keys(inventory).sort(), [
    'ApplicationError',
    'ArticleId',
    'ArticleIdError',
    'DomainError',
    'Movement',
    'MovementError',
    'MovementId',
    'MovementUseCases',
    'PaginationError',
    'Quantity',
    'QuantityError',
    'Stock',
    'StockError',
    'Warehouse',
    'WarehouseError',
    'WarehouseId',
  ]);
});
