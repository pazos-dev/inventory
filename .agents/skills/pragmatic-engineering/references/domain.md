# domain

Entities own behavior and invariants; value objects own their own validation.

## In this repo

- Entity = class in `<concept>/<concept>.ts`. The constructor assigns `readonly` fields through value
  objects and rules, then calls `Object.freeze(this)`. Construction is the validation point.
- Identity is a value object (`ArticleId`, `WarehouseId`, `MovementId`) and `equals()` compares it,
  never the payload.
- Value objects live in `<concept>/value-objects/*.ts`; they validate in their constructor, expose a
  `readonly value`, implement `equals()` and freeze. Add one when the concept has real equality or a
  reusable invariant, not to wrap a `string` that a single rule already validates.
- `Rules` static classes (`ArticleRules`, `MovementRules`, `StockRules`) hold predicates, normalisers
  and decisions that read as business language, and throw the concept error when they fail.
- Immutability over mutation. A state change returns a new instance (`Stock.increase` returns a new
  instance, `Quantity.subtract` returns a new quantity). Do not introduce mutable `_fields` and
  setters without a real need, and say so if you do.
- No repositories, no I/O, no clock reads inside rules. `occurredAt` arrives in the DTO; the domain
  never asks what time it is.
- Deduce rather than declare when the data already says it: `MovementRules.kind` derives the movement
  class from origin and destination instead of accepting a `kind` field.
- Domain services only when behavior belongs to no entity and no value object. None exist yet;
  justify one before adding it.

## Precision and invariants

Preserve quantity precision (`Quantity` is a non-negative integer), reject invalid transitions, and
never return or leave a half-valid aggregate.
