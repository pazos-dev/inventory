import assert from 'node:assert/strict';
import test from 'node:test';

import { PaginationError } from '../../dist/index.js';
// Import profundo a proposito: las reglas de paginacion no son superficie publica y hoy no tienen
// caso de uso que las ejercite, pero el techo de pagina es una decision del core y necesita test.
import { PaginationRules } from '../../dist/application/shared/pagination/rules.js';

test('the page ceiling is owned by the core', () => {
  assert.equal(PaginationRules.MAX_LIMIT, 100);
});

test('a limit inside the ceiling is accepted at both boundaries', () => {
  assert.equal(PaginationRules.limit(1), 1);
  assert.equal(PaginationRules.limit(PaginationRules.MAX_LIMIT), PaginationRules.MAX_LIMIT);
});

test('a limit outside the ceiling is rejected', () => {
  for (const value of [0, 101, -1, 1.5, '10', null, undefined, NaN]) {
    assert.throws(
      () => PaginationRules.limit(value),
      (error) => error instanceof PaginationError && error.name === 'InvalidPageLimitError',
    );
  }
});

test('an offset cannot go below zero', () => {
  assert.equal(PaginationRules.offset(0), 0);
  assert.equal(PaginationRules.offset(40), 40);

  for (const value of [-1, 2.5, '0', null, undefined]) {
    assert.throws(
      () => PaginationRules.offset(value),
      (error) => error instanceof PaginationError && error.name === 'InvalidPageOffsetError',
    );
  }
});
