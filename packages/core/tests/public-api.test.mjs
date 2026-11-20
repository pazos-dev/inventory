import assert from 'node:assert/strict';
import test from 'node:test';

import * as inventory from '../dist/index.js';

test('the package exposes exactly the intended public surface', () => {
  assert.deepEqual(Object.keys(inventory).sort(), [
    'Article',
    'ArticleError',
    'ArticleId',
    'DomainError',
    'InvalidArticleIdError',
    'InvalidArticleNameError',
    'InvalidArticleSkuError',
    'InvalidArticleUnitOfMeasureError',
    'InvalidWarehouseIdError',
    'InvalidWarehouseNameError',
    'Sku',
    'UnitOfMeasure',
    'Warehouse',
    'WarehouseError',
    'WarehouseId',
  ]);
});
