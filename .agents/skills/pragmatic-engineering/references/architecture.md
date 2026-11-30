# architecture

Adapt to scale and to the conventions already present. Do not impose a full Clean Architecture on a
package that does not need it: this repo already runs one shape, keep it.

## In this repo

- Two layers exist today: `domain` and `application`, both inside `packages/core`. A third layer
  (infrastructure) lives in separate packages that implement ports.
- Dependencies point inward: `application` may import `domain`; `domain` imports nothing from
  `application` and never a framework, ORM, HTTP client or Node global.
- Group by business concept (`article`, `warehouse`, `stock`, `movement`), not by technical type.
  Shared mechanisms go to `domain/shared` or `application/shared` only when they are domain-neutral.
- Add a package when an artifact is installable on its own (a PostgreSQL adapter, a REST facade).
  Do not add a package for a folder's worth of code.
- No empty folders, no speculative extension points. A port without a consumer is premature.

## Ask before

A new layer or folder at package root, a new package, a change in dependency direction, or a change
to a public entry point (`packages/*/src/index.ts`, `package.json` `exports`).
