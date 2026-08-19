import type { Value } from "../values/value.js";

/**
 * Variable scope. The document threads a single Environment top→bottom across
 * lines (a left fold), so a line sees every name defined above it. Behind an
 * interface so a future incremental engine can swap in a snapshot/rollback
 * implementation without touching the evaluator.
 */
export interface Environment {
  get(name: string): Value | undefined;
  set(name: string, value: Value): void;
  snapshot(): Record<string, Value>;
}

/**
 * Builds an Environment. An optional `initial` snapshot seeds the variable map —
 * this is the "rollback" half the interface was designed for: the incremental
 * engine restores the env-above a changed line from a cached snapshot and resumes
 * the fold there. Values are immutable, so the shallow copy shares them safely.
 */
export function createEnvironment(initial?: Record<string, Value>): Environment {
  const vars = new Map<string, Value>(initial ? Object.entries(initial) : undefined);
  return {
    get: (name) => vars.get(name),
    set: (name, value) => {
      vars.set(name, value);
    },
    snapshot: () => Object.fromEntries(vars),
  };
}
