# AGENTS.md

This repository is a pnpm monorepo of inventory modules. `packages/core` is the embeddable engine
(domain + application, no transport, ORM or database); extensions are sibling packages that
implement its ports.

## Engineering standard

Apply `.agents/skills/pragmatic-engineering/SKILL.md` to every coding task, and read the reference it
points to for the layer you are about to touch. That skill is a local adaptation of
[pazos-dev/pragmatic-engineering](https://github.com/pazos-dev/pragmatic-engineering) v3.0; where the
upstream standard and this repository disagree, this repository wins and
`references/repo-conventions.md` states how.

In short:

- Inspect existing code and conventions first; reuse an existing rule or value object before writing a
  new one.
- Prefer the smallest complete solution. Preserve correctness, immutability and existing contracts.
- Ask before new dependencies, public API changes, persisted schema changes, new packages or
  folders, major refactors, or changes to the error catalog.
- Run `pnpm check` (typecheck, build, test) and report what was actually verified.

## Non-negotiables of this repo

- Named exports only; one `index.ts` barrel per source folder.
- ESM `NodeNext`: relative imports end in `.js`; types come through `import type`.
- Entities are immutable: `readonly` fields, construction validates, `Object.freeze(this)`.
- Comments only when the reason is not in the code: a constraint, a business rule, a decision that
  would otherwise look arbitrary. No JSDoc restating a signature, no narrating the flow, no
  `@param`/`@returns`.
- One error class per concept with named constructors, extending `DomainError` / `ApplicationError`.
- Domain stays free of frameworks, I/O and clock reads; ports live in `application`.
- Tests are `packages/*/tests/**/*.test.mjs` with `node:test`, reading the built `dist/` — build
  before testing. No mocks; functional fakes for ports.

## Language

Identifiers and public API in English. Source comments in Spanish (accent-free, as the existing
files do). README and docs in Spanish with accents. Test names in English, matching the current suite.
