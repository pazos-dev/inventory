import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Article,
  ArticleError,
  DomainError,
  InvalidArticleNameError,
  InvalidArticleSkuError,
} from '../../dist/index.js';

const dto = { id: 'ART-1', sku: 'ABC-1', name: 'Tornillo', unitOfMeasure: 'un' };

test('an entity error is also a domain error', () => {
  let thrown;

  try {
    new Article({ ...dto, sku: '' });
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown instanceof InvalidArticleSkuError);
  assert.ok(thrown instanceof ArticleError);
  assert.ok(thrown instanceof DomainError);
  assert.ok(thrown instanceof Error);
});

test('each error keeps its own class name', () => {
  assert.throws(
    () => new Article({ ...dto, sku: '' }),
    (error) => error.name === 'InvalidArticleSkuError',
  );
  assert.throws(
    () => new Article({ ...dto, name: '' }),
    (error) => error.name === 'InvalidArticleNameError',
  );

  assert.equal(new ArticleError('x').name, 'ArticleError');
  assert.equal(new DomainError('x').name, 'DomainError');
});

test('catching the domain error catches every article error', () => {
  assert.throws(
    () => new Article({ ...dto, name: '   ' }),
    (error) => error instanceof DomainError && /name/.test(error.message),
  );
});

test('a domain error carries a human readable message', () => {
  assert.throws(
    () => new Article({ ...dto, sku: '  ' }),
    (error) => error instanceof Error && error.message.length > 0 && /sku/.test(error.message),
  );
});
