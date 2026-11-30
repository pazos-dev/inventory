# design patterns

Prefer classical object-oriented implementations when justified, and composition over inheritance.
Justify a new pattern inside the change and report the significant decisions.

| Pattern | Use it here when | Do not |
| --- | --- | --- |
| Factory | Construction depends on data the DTO does not carry, or a confirmed implementation must be selected | Wrap `new Article(dto)` in a factory |
| Strategy | Two interchangeable, confirmed algorithms (for example valuation methods) | Create one strategy per branch of a rule |
| Facade | The package's public entry point (`src/index.ts`) exposing a clean surface to hosts | Absorb business logic into the facade |
| Adapter | Translating an external contract at a real boundary (repository, HTTP) | Adapter around your own domain |
| Repository | A real persistence boundary, as the `<Concept>Repository` ports already do | Generic repository per table |
| Unit of Work | Atomic coordination across repositories | Add it before a second writer exists |
| Specification | Composable predicates genuinely reused, e.g. stock filters | Base class hierarchy for one predicate |
| Policy | A business decision worth naming and swapping | Renaming a single `if` |
| State | Complex transitions between explicit states | A state machine for a two-value flag |
| Domain event / bus | Only when a confirmed consumer needs decoupling | Events to orchestrate a transaction |

## In this repo

- The pattern catalogue is small on purpose: `Rules` static classes, value objects, ports and
  immutable entities already carry most of the design.
- Static classes with a private constructor (`ArticleRules`, `ArticleUseCases`, `PaginationRules`)
  are the local idiom for stateless helpers. Compose them, do not inherit from them.
- Discriminated unions (`ArticleRegistration`, `MovementKind`) are preferred over class hierarchies
  for closed sets of outcomes.
- Singleton, decorator and observer have no place in `core` today; adding one needs approval and a
  named need.
