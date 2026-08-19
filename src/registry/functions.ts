import { utcDate } from "./dates.js";
import { datetimeValue, errorValue, numberValue, type Value } from "../values/value.js";

/**
 * The function registry — the extensibility seam for calls (DESIGN → "Add a
 * function"). Adding a function is a **data entry** here: a `name`, an `arity`
 * range, and a pure `impl`. The lexer and parser never learn which identifiers
 * are functions — the parser emits a `call` node for *any* `identifier(...)`,
 * and the evaluator resolves the name here; an unmatched name becomes an
 * `unknown-function` error.
 *
 * Phase 3 functions operate on plain `number`s and reject quantities / money /
 * percentages with a `type-mismatch`. Teaching a function about other value
 * kinds (e.g. `abs` of a quantity, `round` of money) is a future, local change
 * to that one `impl` — no registry or parser surgery.
 */
export interface FunctionDefinition {
  name: string;
  /** Alternative names (e.g. Russian) that resolve to the same function. */
  aliases?: string[];
  /** Accepted argument count; `max: Infinity` marks a variadic function. */
  arity: { min: number; max: number };
  impl: (args: Value[]) => Value;
}

/** Unwrap args to plain numbers, or `undefined` if any isn't a number. */
function asNumbers(args: Value[]): number[] | undefined {
  const out: number[] = [];
  for (const arg of args) {
    if (arg.kind !== "number") return undefined;
    out.push(arg.value);
  }
  return out;
}

/** Wrap a numeric `impl` so each function shares the "numbers only" guard. */
function numeric(name: string, fn: (nums: number[]) => number): FunctionDefinition["impl"] {
  return (args) => {
    const nums = asNumbers(args);
    if (!nums) return errorValue("type-mismatch", `${name} expects numbers`);
    return numberValue(fn(nums));
  };
}

// Russian aliases are additive. `мин`/`макс` also double as the abbreviated
// minute/no unit — but a function is only ever resolved in *call* position
// (`мин(…)`), a different syntactic context from a `<number> мин` quantity, so
// they never collide. `минимум`/`максимум` are the unambiguous spelled-out forms.
const DEFINITIONS: FunctionDefinition[] = [
  { name: "round", aliases: ["округлить", "округл"], arity: { min: 1, max: 1 }, impl: numeric("round", ([x]) => Math.round(x)) },
  { name: "sqrt", aliases: ["корень"], arity: { min: 1, max: 1 }, impl: numeric("sqrt", ([x]) => Math.sqrt(x)) },
  { name: "abs", aliases: ["модуль"], arity: { min: 1, max: 1 }, impl: numeric("abs", ([x]) => Math.abs(x)) },
  { name: "min", aliases: ["мин", "минимум"], arity: { min: 1, max: Infinity }, impl: numeric("min", (xs) => Math.min(...xs)) },
  { name: "max", aliases: ["макс", "максимум"], arity: { min: 1, max: Infinity }, impl: numeric("max", (xs) => Math.max(...xs)) },
  // The explicit-date constructor (Phase 4). Unlike the numeric functions it
  // returns a `datetime`, so it can't use the `numeric` wrapper — but it reuses
  // the same `call` machinery and the `asNumbers` guard. Month is 1-based; the
  // pure `utcDate` (Date.UTC, no clock read) lives in registry/dates.ts.
  {
    name: "date",
    aliases: ["дата"],
    arity: { min: 3, max: 3 },
    impl: (args) => {
      const nums = asNumbers(args);
      if (!nums) return errorValue("type-mismatch", "date() expects numbers (year, month, day)");
      const [year, month, day] = nums;
      return datetimeValue(utcDate(year, month, day));
    },
  },
];

// Lowercased keys + lowercased lookups → case-insensitive, matching units.
const BY_NAME = new Map<string, FunctionDefinition>();
for (const def of DEFINITIONS) {
  BY_NAME.set(def.name.toLowerCase(), def);
  for (const alias of def.aliases ?? []) BY_NAME.set(alias.toLowerCase(), def);
}

/** Resolve a function name to its definition (case-insensitive). */
export function lookupFunction(name: string): FunctionDefinition | undefined {
  return BY_NAME.get(name.toLowerCase());
}

/** Whether `name` is a registered function — used by the highlighter. */
export function isFunction(name: string): boolean {
  return BY_NAME.has(name.toLowerCase());
}

/**
 * Whether `name` may be called with the *single* argument of the no-paren call
 * sugar (`sqrt 16`) — i.e. a registered function whose arity admits one
 * argument. Multi-argument-only functions like `date(y, m, d)` are excluded, so
 * "date 2024" stays prose rather than degrading to an arity error. Shared by the
 * parser (which forms the `call` node) and the highlighter (which colours the
 * name as a `function`), so the two never drift on which words are sugar.
 */
export function acceptsBareCall(name: string): boolean {
  const def = BY_NAME.get(name.toLowerCase());
  return def !== undefined && def.arity.min <= 1 && def.arity.max >= 1;
}
