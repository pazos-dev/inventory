// Declaraciones minimas del arnes de pruebas.
//
// El paquete no depende de @types/node y las suites solo usan dos builtins, asi que se declaran
// aca en vez de sumar una dependencia de tipos solo para esto.

declare module 'node:test' {
  function test(name: string, body: () => void | Promise<void>): Promise<void>;
  export default test;
}

declare module 'node:assert/strict' {
  export function equal(actual: unknown, expected: unknown, message?: string): void;
  export function notEqual(actual: unknown, expected: unknown, message?: string): void;
  export function deepEqual(actual: unknown, expected: unknown, message?: string): void;
  export function ok(value: unknown, message?: string): asserts value;
  export function rejects(body: () => Promise<unknown>, message?: string): Promise<void>;
  export function fail(message?: string): never;
}
