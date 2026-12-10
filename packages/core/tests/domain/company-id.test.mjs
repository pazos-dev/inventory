import assert from 'node:assert/strict';
import test from 'node:test';

import { CompanyId, CompanyIdError, DomainError } from '../../dist/index.js';

test('a company id is the reference the other engine knows the company by', () => {
  const id = new CompanyId(' EMP-1 ');

  assert.ok(id instanceof CompanyId);
  assert.equal(id.value, 'EMP-1');
  assert.equal(id.toString(), 'EMP-1');
  assert.ok(Object.isFrozen(id));
});

test('two company ids with the same text are the same reference', () => {
  assert.equal(new CompanyId('EMP-1').equals(new CompanyId(' EMP-1 ')), true);
  assert.equal(new CompanyId('EMP-1').equals(new CompanyId('EMP-2')), false);
});

test('a company id rejects a blank reference', () => {
  for (const value of ['', '   ']) {
    assert.throws(
      () => new CompanyId(value),
      (error) =>
        error instanceof CompanyIdError &&
        error instanceof DomainError &&
        error.name === 'InvalidCompanyIdError' &&
        error.message === 'company id must be a non-empty string',
    );
  }
});

test('a company id cannot be reassigned after it is built', () => {
  const id = new CompanyId('EMP-1');

  assert.throws(() => {
    id.value = 'EMP-2';
  }, TypeError);
  assert.equal(id.value, 'EMP-1');
});
