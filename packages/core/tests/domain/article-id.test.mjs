import assert from 'node:assert/strict';
import test from 'node:test';

import { ArticleId, ArticleIdError, DomainError } from '../../dist/index.js';

test('an article id is the reference the catalog article is known by', () => {
  const id = new ArticleId(' ART-1 ');

  assert.ok(id instanceof ArticleId);
  assert.equal(id.value, 'ART-1');
  assert.equal(id.toString(), 'ART-1');
  assert.ok(Object.isFrozen(id));
});

test('two article ids with the same text are the same reference', () => {
  assert.equal(new ArticleId('ART-1').equals(new ArticleId(' ART-1 ')), true);
  assert.equal(new ArticleId('ART-1').equals(new ArticleId('ART-2')), false);
});

test('an article id rejects a blank reference', () => {
  for (const value of ['', '   ']) {
    assert.throws(
      () => new ArticleId(value),
      (error) =>
        error instanceof ArticleIdError &&
        error instanceof DomainError &&
        error.name === 'InvalidArticleIdError' &&
        error.message === 'article id must be a non-empty string',
    );
  }
});

test('an article id cannot be reassigned after it is built', () => {
  const id = new ArticleId('ART-1');

  assert.throws(() => {
    id.value = 'ART-2';
  }, TypeError);
  assert.equal(id.value, 'ART-1');
});
