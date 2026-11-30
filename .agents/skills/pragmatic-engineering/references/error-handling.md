# error handling

Throw exceptions by default; use a result type only when the outcome is a business decision.

## In this repo

- One error class per concept, extending `DomainError` or `ApplicationError`, with named static
  constructors for each case. `error.name` is the stable identifier a host matches on.

  ```ts
  export class StockError extends DomainError {
    static insufficientStock(available: number, requested: number): StockError {
      return new StockError(
        `No hay existencia suficiente: hay ${available} y se piden ${requested}`,
        'InsufficientStockError',
      );
    }
  }
  ```

- `DomainError` is the single catch point for any business rule broken; adapters translate it to
  their own vocabulary. `ApplicationError` is also a business error (see `PaginationError`).
- Do not add one class per case, and do not rename an existing `name` value: hosts may match on it.
- Guard clauses and early returns over nesting. A rule that decides should fail, not return a
  nullable result: `StockRules.quantityAfterDecrease` subtracts or throws, and never returns a
  partial balance.
- Domain never throws transport errors (no HTTP status, no SQL codes).
- Catch only to recover, translate, clean up or add context; preserve the cause. If you wrap, pass
  the original error along.
- Validate before mutating or persisting; here that means constructing the entity before touching
  the repository.
- Non-failure outcomes at a boundary are values, not exceptions: `null` for absence,
  `ArticleRegistration` for a decision. Reserve throwing for invalid input.
- Do not log inside the core; the host decides where a failure is reported.
