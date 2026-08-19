/**
 * The constants registry — predefined named numbers (DESIGN → extensibility).
 * Pure data: adding `phi` or `c` is one row. Like units and functions, the lexer
 * keeps `pi` a plain `identifier`; the evaluator consults this table when an
 * identifier isn't a user variable.
 *
 * Resolution order is **env first, then constants**: a user's `pi = 3` shadows
 * the constant on the lines below it. Constants are a fallback, not reserved
 * words, so they never block a name a note happens to use as a variable.
 */
const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

/** The value of a named constant, or `undefined` if there is none. */
export function lookupConstant(name: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(CONSTANTS, name)
    ? CONSTANTS[name]
    : undefined;
}
