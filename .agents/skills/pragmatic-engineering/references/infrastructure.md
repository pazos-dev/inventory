# infrastructure

Nothing of this layer lives in `packages/core`. Infrastructure is a sibling package that depends on
the core, never the other way around.

## In this repo

- An adapter package implements the core's port interfaces (`ArticleRepository`, ...) and translates
  between domain objects and its own technology. Rows, SQL and JSON never cross into the domain.
- Rehydrate by constructing entities and value objects. That is the only validation route; do not
  bypass it with casts or an `Object.create` shortcut.
- One concrete repository per aggregate; generic repositories only when behavior is genuinely shared.
  A mirrored interface per class is noise.
- The host owns the dependency: the core never opens connections, reads environment configuration or
  manages a pool.
- Mappers are arrow functions when they are one-liners, and only when the representations differ.
- Persist the constraints the domain relies on (SKU uniqueness, non-negative quantity); a pre-check
  in a use case does not prevent races.
- Preserve error causes when translating. Do not leak driver error types into the port contract.
- Until such a package exists, do not scaffold one speculatively: state what you need and ask.
