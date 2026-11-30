# Repo conventions (authoritative)

Observed in `packages/core` and enforced by this skill. If a change needs to break one of these,
say so explicitly and get approval first.

## Packages and layers

- One publishable artifact per package: `packages/<name>`. `@pazos-dev/inventory-core` is the
  engine; it holds domain **and** application, with no transport, ORM or database dependency.
- Extensions are sibling packages that implement the core's ports. The core never imports them.
- Dependencies point inward: `domain` knows nothing about `application`; `application` imports
  `domain`; infrastructure (another package) imports `application` + `domain`.
- Cross-concept imports go through the concept barrel (`../../domain/article/index.js`). Inside a
  concept, import the concrete file (`./rules.js`).

## Concept anatomy

```
src/domain/<concept>/
  <concept>.ts        entity class
  rules.ts            <Concept>Rules, static, private constructor
  errors.ts           <Concept>Error with named constructors
  dto.ts              Create<Concept>Dto and friends
  value-objects/*.ts  one concept per file, owns its own validation
  index.ts            barrel: export { Entity }, export type { Dto }
```

`src/application/<concept>/` holds `use-cases.ts` (`<Concept>UseCases`, static methods),
`ports.ts` (interfaces) and `index.ts`. Cross-cutting application helpers live in
`src/application/shared/` (`errors/`, `pagination/`, `rules.ts` beside its concept).

Shared, domain-neutral mechanisms live in `src/domain/shared/`: `errors/`, `rules/{text,number,date}.ts`,
`value-objects/`. Domain rules never move there just for reuse across concepts.

## TypeScript shape that the compiler enforces

- ESM `NodeNext`, `strict`, `verbatimModuleSyntax`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitOverride`, `verbatimModuleSyntax`, `noUnusedLocals`,
  `noUnusedParameters`, `types: []`.
- Every relative import ends in `.js`, even from `.ts` sources.
- Type-only imports must use `import type`; mixing value and type in one statement is rejected.
- Optional properties cannot be assigned `undefined` under `exactOptionalPropertyTypes`; widen the
  type or omit the key.
- Indexing an array or record yields `T | undefined`; narrow it, never assert with `!`.

## Exports

- Named exports only. There are no default exports in this repo; do not introduce one.
- Every source folder has an `index.ts` that exports the intended surface, publicly visible types
  included (`export type { CreateArticleDto } from './dto.js'`).
- Never export tests, fixtures or secrets through a barrel.

## Entity style

- Construction validates: the constructor only assigns, and every assignment goes through a value
  object or a rule. An instance that exists is a valid instance.
- `readonly` public fields plus `Object.freeze(this)` at the end of the constructor. No defensive
  getters when the field is already `readonly`.
- No mutation. Operations that would change state return a new instance (`Stock.increase` /
  `decrease` return a new `Stock`) or are rejected. `private _name` and getters only appear if a
  genuinely mutable field ever exists — today nothing in `core` mutates.
- Identity is explicit: `equals(other)` compares the identity value object, never the payload.

## Errors

- One exported error class per concept, extending `DomainError` (domain) or `ApplicationError`
  (application). Cases are named static constructors, so callers need one import per concept:

  ```ts
  export class ArticleError extends DomainError {
    static invalidSku(): ArticleError {
      return new ArticleError('...', 'InvalidArticleSkuError');
    }
  }
  ```

- `error.name` is the stable identifier a host can match on. Do not rename an existing one.
- Concrete per-case classes are the upstream default and are **not** used here; adding some is an
  error-catalog change that needs approval.
- Domain throws; use cases may also return a discriminated result when the outcome is a business
  decision rather than a failure (`ArticleRegistration` with `status: 'created' | 'skuTaken'`).
  Not finding something returns `null`; a malformed identity throws.

## Application style

- Static classes with a private constructor; dependencies are the first parameters, typed by ports
  (`ArticleUseCases.register(articles: ArticleRepository, dto)`). No DI container, no decorators.
- The use case orchestrates only: it validates by constructing the entity, resolves what the domain
  cannot know (free SKU, page size) and persists through the port. It never restates a domain rule.
- Ports are plain `interface`s in `ports.ts`, expressed in domain terms (`Article`, `ArticleId`),
  never rows or JSON. A port exists only for a real boundary.
- Pagination uses the `limit + 1` probe (`PaginationRules`) so no `COUNT` is needed.

## Checks and commands

```bash
pnpm typecheck   # tsc --noEmit per package
pnpm build       # tsc -p tsconfig.build.json, emits dist/
pnpm test        # packages/*/scripts/run-tests.mjs -> node --test tests/**/*.test.mjs
pnpm check       # typecheck + build + test
```

There is no linter in this repo. Type checking plus semantic review is the gate, so review the diff
yourself; do not claim a lint pass.

## Language

| Artifact | Language |
| --- | --- |
| Identifiers, public API, exported types | English (`Article`, `CreateArticleDto`, `ArticleUseCases`) |
| Source comments and doc comments | Spanish, no accents or `ñ` in existing files (keep that ASCII style) |
| README, package docs | Spanish with correct accents |
| Test names, test file names | English, matching `tests/domain/article.test.mjs` |
| Commit messages | Conventional Commits, English subject |

The upstream standard asks for Spanish test names. This repo's suite is English, so English wins
here; do not rewrite existing test names.
