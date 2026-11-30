# project structure

- `camelCase.ts` file names, except framework-mandated names and config/test suffixes
  (`.test.mjs`, `tsconfig.build.json`, `run-tests.mjs`).
- Group by business concept and responsibility; one concept folder per aggregate.
- Every source folder has an `index.ts` barrel with explicit exports; avoid cycles. Import the
  concrete file inside a concept and the barrel across concepts.
- Directory depth stays minimal: `domain/<concept>/value-objects/*.ts` is the deepest shape used.
- Centralise a helper the first time it is shared, in the place that owns it:
  `domain/shared/rules/{text,number,date}.ts` for domain-neutral text/number/date semantics. Never
  move business rules there for convenience.
- Files are reviewed from 300 lines; over 500 needs an explicit reason. Limits are advisory, and
  splitting a cohesive file into fragments is worse than keeping it long.
- Search for an existing rule, value object or error before writing a new file. `TextRules`,
  `NumberRules`, `DateRules`, `Quantity` and `PaginationRules` already cover a lot.
- Keep guards and rules beside the entity and grouped by concept: `stock.ts`, `rules.ts`,
  `errors.ts`, `dto.ts`, `index.ts`. Do not create `guards/` or `rules/` folders, and never one file
  per predicate.
- Never export tests or fixtures through a barrel; they stay under `packages/*/tests/`.
