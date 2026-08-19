/**
 * Aggregate words — `sum`/`total`, `average`/`avg`, `prev`/`previous` — that
 * reference the values of the preceding lines in the current **block** (the run
 * of lines back to the last blank line). Like constants (registry/constants.ts)
 * and relative-date words (registry/dates.ts), they stay plain `identifier`
 * tokens in the lexer (DESIGN → "three stable seams") and resolve as a
 * **fallback** in the evaluator's `resolveIdentifier` chain — env → constants →
 * relative dates → aggregates — so a user's `sum = 5` shadows the keyword on the
 * lines below it. They are *not* new grammar; the parser is untouched.
 *
 * This registry owns only the *vocabulary* (which word denotes which aggregate).
 * The reduction over the block — summing by reusing `operations.ts` `+`, so a
 * mixed-kind block errors exactly as a manual `+` would — lives in operations.ts
 * (`aggregateValue`), the home of value semantics; this file stays pure data, the
 * same split units/currencies/functions use.
 */
export type AggregateKind = "sum" | "average" | "prev";

// Keys are lowercased; lookups lowercase the query, so words resolve
// case-insensitively (like every alias). Russian aggregate words are additive.
const AGGREGATE_WORDS: Record<string, AggregateKind> = {
  sum: "sum",
  total: "sum",
  average: "average",
  avg: "average",
  prev: "prev",
  previous: "prev",
  // Russian: сумма/сум/итог/итого (sum), среднее/сред/средн (average),
  // пред/предыдущее/прошлое (prev).
  сумма: "sum",
  сум: "sum",
  итог: "sum",
  итого: "sum",
  среднее: "average",
  сред: "average",
  средн: "average",
  пред: "prev",
  предыдущее: "prev",
  прошлое: "prev",
};

/** The aggregate a word denotes, or `undefined` if it isn't an aggregate word. */
export function lookupAggregateWord(name: string): AggregateKind | undefined {
  const key = name.toLowerCase();
  return Object.prototype.hasOwnProperty.call(AGGREGATE_WORDS, key) ? AGGREGATE_WORDS[key] : undefined;
}

/** Whether `name` is an aggregate word — used by the highlighter (→ `keyword`). */
export function isAggregateWord(name: string): boolean {
  return lookupAggregateWord(name) !== undefined;
}
