# testing

## The stack in this repo

- Node's built-in test runner, not Vitest: `node:test` plus `node:assert/strict`.
- Files: `packages/<pkg>/tests/**/*.test.mjs`, named after what they cover
  (`tests/domain/article.test.mjs`, `tests/domain/article-errors.test.mjs`,
  `tests/public-api.test.mjs`).
- Suite discovery is `packages/<pkg>/scripts/run-tests.mjs`; it fails the package when
  `tests/` is empty.
- Tests import the built package (`from '../../dist/index.js'`), so **build before testing**:

  ```bash
  pnpm --filter @pazos-dev/inventory-core build
  pnpm --filter @pazos-dev/inventory-core test
  # or from the repo root
  pnpm check
  ```

- Test names are English sentences describing behavior, as the existing suite does. Comments inside
  the test, when needed, follow the same Spanish-without-accents style as the sources.

## What to test

- Observable behavior and invariants through the public API: construction, normalisation, equality,
  rejected operations, error identity (`error.name`, `instanceof DomainError`), immutability
  (`Object.isFrozen`, rejected assignment), and that a rejected operation leaves state unchanged.
- Every rule boundary: valid value, invalid value, boundary value. `article-errors.test.mjs` covers
  the error catalog; extend it instead of creating a parallel file.
- Use cases: exercise them with functional fakes of the ports (plain objects with the interface's
  methods), keeping the real domain. Assert the returned discriminated result, not internal calls.
- No mocks, no spies, no assertion on private fields, no coverage threshold. Determinism: pass dates
  in the DTO, never read the clock, and make each test independent.

## Rules

- Never delete a failing test, weaken an assertion, or skip with `.skip` to get green.
- TDD for complex logic and bug fixes: write the failing case first, then implement.
- Run the affected package, then `pnpm check` at the root before reporting. Report exactly which
  commands ran and anything unverified.

## Public surface

`tests/public-api.test.mjs` pins the package barrel. When a class, error or type is added to the
public API, extend that test; that is how a contract change becomes visible in review.
