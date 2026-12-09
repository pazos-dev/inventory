# application

Separate commands and queries logically; no bus, no event sourcing, no separate databases required.

## In this repo

- One `<Concept>UseCases` static class per concept, private constructor, static async methods. The
  first parameters are the ports it needs, then the input DTO or identity value. When a concept has
  both writes and reads, split it by intent into `<Concept>Commands` and `<Concept>Queries`
  (separate `commands.ts` / `queries.ts` files, no bus) and split the port the same way:
  `<Concept>Writer` and `<Concept>Reader`, so a query cannot write and each use case receives only
  the strategy it needs.
- Let the write port answer instead of pre-reading: `insert` returns `idTaken` with the stored
  entity, `update`/`delete` return whether they touched anything. One round trip per command and no
  window between the check and the write; the concurrency guarantee stays with the adapter.
- The use case orchestrates: construct the entity first (so shape errors fail as domain errors and
  normalisation happens before any query), then resolve what the domain cannot know, then persist.
- Never restate a domain rule in a use case. If a check needs the repository it belongs here; if it
  is intrinsic it belongs to the entity or its rules.
- Results: return the entity internally, a DTO at a package boundary when it leaks. When an outcome
  is a business decision, return a discriminated union instead of throwing (`ArticleRegistration`
  with `status: 'created' | 'skuTaken'`). Absence returns `null`. Invalid input throws.
- Ports: plain interfaces in `ports.ts`, expressed in domain terms, injected as parameters (no
  container, no decorators). That interface is the Strategy seam: implementations are
  interchangeable and the use case never knows which one it got. Document the limit contract when
  a use case depends on it (`limit + 1` probe in `list`).
- No DI container, no decorators, no global mutable configuration. Dependencies are parameters.
- Queries never mutate business state. Repository-dependent preconditions and authorization
  orchestration belong here; races are closed by the adapter's constraints and transactions, not by
  a pre-check alone.
