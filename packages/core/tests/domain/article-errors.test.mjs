import assert from 'node:assert/strict';
import test from 'node:test';

import { Article, ArticleError, DomainError } from '../../dist/index.js';

const dto = { id: 'ART-1', sku: 'ABC-1', name: 'Tornillo', unitOfMeasure: 'un' };

test('an entity error is also a domain error', () => {
  let thrown;

  try {
    new Article({ ...dto, sku: '' });
  } catch (error) {
    thrown = error;
  }

  assert.ok(thrown instanceof ArticleError);
  assert.ok(thrown instanceof DomainError);
  assert.ok(thrown instanceof Error);
  assert.equal(thrown.name, 'InvalidArticleSkuError');
});

test('every article error keeps its own name', () => {
  assert.throws(
    () => new Article({ ...dto, sku: '' }),
    (error) => error.name === 'InvalidArticleSkuError',
  );
  assert.throws(
    () => new Article({ ...dto, name: '' }),
    (error) => error.name === 'InvalidArticleNameError',
  );
  assert.throws(
    () => new Article({ ...dto, id: '' }),
    (error) => error.name === 'InvalidArticleIdError',
  );
});

test('catching the article error catches every case without imports per case', () => {
  assert.throws(
    () => new Article({ ...dto, name: '   ' }),
    (error) => error instanceof ArticleError && /name/.test(error.message),
  );
});

test('a domain error carries a human readable message', () => {
  assert.throws(
    () => new Article({ ...dto, sku: '  ' }),
    (error) => error instanceof Error && error.message.length > 0 && /sku/.test(error.message),
  );
});
