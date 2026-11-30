# anti patterns

Reject speculative generality, middle men, god objects, shotgun surgery, primitive obsession,
interface and factory explosions, premature optimisation, over-fragmentation, pattern abuse,
redundant defensive checks and reinventing what already exists.

## Apply per change

Review every new class, interface, file, folder, dependency, abstraction and configuration entry for
one distinct responsibility or one confirmed need. Small related improvements are allowed; an
unauthorised major refactor is not.

Preserve transactions, invariants, concurrency control, idempotency, authorization, precision and
meaningful tests. Do not deduplicate semantically distinct rules just because their code looks alike.

## Local offenders

- **Python-style wrapper layers**: a `Rules` class that only forwards to `TextRules`. Call the shared
  rule directly.
- **Empty pairs**: a rules file plus a guards file where neither has more than one caller and the
  entity never mutates.
- **Primitive obsession**: a `string` parameter where `Sku`, `ArticleId` or `Quantity` exists.
- **Mirrored interfaces**: an interface for a class that has exactly one implementation and no
  boundary.
- **Barrel bypasses**: deep imports into another concept's internals instead of its `index.ts`, or
  duplicate exports that create cycles.
- **Result inflation**: wrapping a genuinely exceptional failure in a union, or throwing for an
  ordinary business decision that the caller must handle.
- **Defensive duplication**: the same validity check in the DTO, the entity and the rule.
- **Test theatre**: asserting `instanceof` alone, restating the implementation, or adding a case for
  every getter.
- **Spec scaffolding**: a base `Rule`, a registry, a validation engine or a chain of responsibility
  that no requirement asked for.
