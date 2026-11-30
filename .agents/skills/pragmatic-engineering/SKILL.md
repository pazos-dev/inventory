---
name: pragmatic-engineering
description: Pragmatic engineering standard for the inventory monorepo. Use when implementing, designing, refactoring or reviewing code under packages/* so the change follows this repo's layered domain/application style, strict ESM TypeScript, one-error-class-per-concept policy, named-export barrels and node:test suites that read the built dist.
---

# Pragmatic Engineering — inventory edition

Derived from `pazos-dev/pragmatic-engineering` v3.0 and rewritten against what `packages/core`
already does. Where the upstream standard and this repo disagree, this repo wins. Every reference
file carries the local case; `references/repo-conventions.md` holds the authoritative map.

## Non-negotiables

1. Inspect before editing: the concept folder you touch, its `rules.ts`, its `errors.ts`, the
   nearest `index.ts` barrel and the tests that already cover it. Search for an existing value
   object or rule before writing a new one.
2. Deliver the smallest complete solution. Preserve existing contracts, invariants, precision and
   immutability. Small related reversible improvements are allowed.
3. Ask before: a new dependency, a public API change, a persisted schema or format change, a folder
   or layer that does not exist yet, or a change of the error catalog.
4. Justify every new class, file, interface and abstraction with one distinct responsibility. This
   repo already refuses speculative layers: match that.
5. Run the affected checks (`pnpm build` before tests, see `references/testing.md`) and report what
   actually ran. Never weaken or delete a failing check.
6. Report briefly: what changed, decisions taken, checks run, anything left unverified.

## Workflow

1. Locate the concept (`domain/<concept>` or `application/<concept>`) and read its current code.
2. State requirements and invariants; pick the smallest complete change.
3. Read the references that apply to the layer you are touching — not all of them.
4. Implement: rules validate, value objects own their invariants, entities freeze, ports stay in
   application, infrastructure stays out of the core.
5. Add or extend `.test.mjs` cases with `node:test`; rebuild `dist` so the suite sees the change.
6. Review the diff against `references/review-checklist.md`; fix or request an explicit exception.

## This repo in one table

| Item | How it works here |
| --- | --- |
| Layout | `packages/*` — one publishable artifact per package; `core` has domain + application, extensions implement its ports |
| Concept folder | `<concept>/<concept>.ts`, `rules.ts`, `errors.ts`, `dto.ts`, `value-objects/*`, `index.ts` |
| Mutation | Entities are immutable: `readonly` fields, assigned once in the constructor, `Object.freeze(this)` |
| Validation | `Rules` static classes own predicates and normalisation; they throw the concept error |
| Errors | One error class per concept with named constructors, extending `DomainError` / `ApplicationError` |
| Exports | Named exports only; one `index.ts` barrel per source folder; relative imports end in `.js` |
| Tests | `packages/*/tests/**/*.test.mjs`, Node test runner, import from `dist/index.js` |
| Commands | `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm check` (all three) |
| Language | Identifiers and public API in English; code comments in Spanish (accent-free in existing sources); README/docs in Spanish with accents; test names in English, as the current suite does |

## References

Read only what the layer you touch needs.

- [repo-conventions](references/repo-conventions.md) — authoritative: layout, exports, errors, commands, language.
- [architecture](references/architecture.md) — when adding a package, folder or layer.
- [domain](references/domain.md) — when adding or changing an entity, value object or rule.
- [application](references/application.md) — when adding a use case, port or result type.
- [infrastructure](references/infrastructure.md) — when adding an adapter package.
- [project-structure](references/project-structure.md) — when deciding where a file goes.
- [coding-style](references/coding-style.md) — when writing any TypeScript here.
- [design-patterns](references/design-patterns.md) — when an abstraction needs justification.
- [error-handling](references/error-handling.md) — when a failure path is added or changed.
- [guards-and-rules](references/guards-and-rules.md) — when validation logic grows or repeats.
- [testing](references/testing.md) — when writing or running tests.
- [anti-patterns](references/anti-patterns.md) — when reviewing for over-engineering.
- [review-checklist](references/review-checklist.md) — before closing any change.
