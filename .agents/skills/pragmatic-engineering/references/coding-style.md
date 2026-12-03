# coding style

## In this repo

- Strict TypeScript, ESM, semicolons, double quotes, 2-space indent, LF, final newline, `camelCase`
  filenames (`.editorconfig` and `tsconfig.json` enforce the rest).
- Named exports only. Barrels re-export; they do not compute.
- `import type` for types (`verbatimModuleSyntax`), and every relative import ends in `.js`.
- `readonly` public fields for immutable values, `Object.freeze(this)` in the constructor. Native
  getters (`get name()`) only when the getter carries meaning; `private _name` only for genuinely
  mutable internal state, which does not exist in `core` today.
- Prefer `type` aliases; `interface` for contracts (ports). Use `satisfies` and `as const` where they
  remove annotations.
- Standalone helpers are static methods on a concept class (`TextRules.isNonEmptyText`) or arrow
  constants; class methods stay ordinary methods.
- Prefer `const`, inference, destructuring, `async`/`await`, optional chaining, `??`, spread.
- Never `any` to escape typing; narrow `unknown`. No `!`, no double casts, no `as` to silence the
  compiler. `noUncheckedIndexedAccess` means an index access may be `undefined`: narrow it.
- Prefer guard clauses and early returns over nesting.
- Comments explain why, the constraint, or the business reason; the existing sources do this in
  Spanish without accents. Do not narrate what the code already says. One line where a decision
  would otherwise look arbitrary; no per-method JSDoc, no `@param`/`@returns`, no paragraph unless
  a real trade-off is being recorded.
- No `console.*` and no environment reads in `src`.
