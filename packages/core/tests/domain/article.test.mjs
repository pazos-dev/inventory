import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Article,
  ArticleError,
  ArticleId,
  Sku,
  UnitOfMeasure,
} from '../../dist/index.js';

const dto = {
  id: 'ART-1',
  sku: ' abc-1 ',
  name: '  Tornillo hexagonal  ',
  unitOfMeasure: 'UN',
};

test('an article is an object built from its dto', () => {
  const article = new Article(dto);

  assert.ok(article instanceof Article);
  assert.ok(article.id instanceof ArticleId);
  assert.ok(article.sku instanceof Sku);
  assert.ok(article.unitOfMeasure instanceof UnitOfMeasure);
  assert.equal(article.id.value, 'ART-1');
  assert.equal(article.sku.value, 'ABC-1');
  assert.equal(article.name, 'Tornillo hexagonal');
  assert.equal(article.unitOfMeasure.value, 'un');
});

test('an article and its value objects are frozen', () => {
  const article = new Article(dto);

  assert.ok(Object.isFrozen(article));
  assert.ok(Object.isFrozen(article.sku));
  assert.ok(Object.isFrozen(article.unitOfMeasure));
  assert.throws(() => {
    article.name = 'Otro nombre';
  }, TypeError);
});

test('two articles with the same identity are equal', () => {
  const article = new Article(dto);
  const sameIdentity = new Article({ ...dto, name: 'Otra descripcion', sku: 'XYZ-9' });
  const otherIdentity = new Article({ ...dto, id: 'ART-2' });

  assert.equal(article.equals(sameIdentity), true);
  assert.equal(article.equals(otherIdentity), false);
});

test('an article rejects an invalid sku with the sku error', () => {
  assert.throws(
    () => new Article({ ...dto, sku: '   ' }),
    (error) => error instanceof ArticleError && error.name === 'InvalidArticleSkuError',
  );
});

test('an article rejects an invalid name with the name error', () => {
  assert.throws(
    () => new Article({ ...dto, name: '' }),
    (error) => error instanceof ArticleError && error.name === 'InvalidArticleNameError',
  );
});

test('an article rejects an invalid unit of measure with the unit error', () => {
  assert.throws(
    () => new Article({ ...dto, unitOfMeasure: '  ' }),
    (error) => error instanceof ArticleError && error.name === 'InvalidArticleUnitOfMeasureError',
  );
});

test('an article rejects an invalid identity with the id error', () => {
  assert.throws(
    () => new Article({ ...dto, id: ' ' }),
    (error) => error instanceof ArticleError && error.name === 'InvalidArticleIdError',
  );
});

test('an article rejects a dto without its required text', () => {
  const incomplete = { id: 'ART-1', sku: 'ABC-1', name: 'Tornillo' };

  assert.throws(
    () => new Article(incomplete),
    (error) => error instanceof ArticleError && error.name === 'InvalidArticleUnitOfMeasureError',
  );
});

test('a sku is a value object with its own equality and text form', () => {
  const sku = new Sku(' abc-1 ');

  assert.equal(sku.value, 'ABC-1');
  assert.equal(sku.equals(new Sku('ABC-1')), true);
  assert.equal(sku.equals(new Sku('ABC-2')), false);
  assert.equal(sku.toString(), 'ABC-1');
});

test('a unit of measure normalizes to lowercase', () => {
  assert.equal(new UnitOfMeasure('  KG ').value, 'kg');
});
