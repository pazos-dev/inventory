# application

Separate commands and queries logically; no bus, no event sourcing, no separate databases required.

## In this repo

- One `<Concept>UseCases` static class per concept, private constructor, static async methods. The
  first parameters are the ports it needs, then the input DTO or identity value.
- The use case orchestrates: construct the entity first (so shape errors fail as domain errors and
  normalisation happens before any query), then resolve what the domain cannot know, then persist.
- Never restate a domain rule in a use case. If a check needs the repository it belongs here; if it
  is intrinsic it belongs to the entity or its rules.
- Results: return the entity internally, a DTO at a package boundary when it leaks. When an outcome
  is a business decision, return a discriminated union instead of throwing (`ArticleRegistration`
  with `status: 'created' | 'skuTaken'`). Absence returns `null`. Invalid input throws.
- Ports: plain interfaces in `ports.ts`, expressed in domain terms. Document the limit contract when
  a use case depends on it (`limit + 1` probe in `list`).
- No DI container, no decorators, no global mutable configuration. Dependencies are parameters.
- Queries never mutate business state. Repository-dependent preconditions and authorization
  orchestration belong here; races are closed by the adapter's constraints and transactions, not by
  a pre-check alone.
