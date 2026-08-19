import {
  dimensionsEqual,
  type DisplayUnit,
  type DurationDisplayUnit,
  type Value,
} from "./value.js";

/**
 * Structural equality for the incremental session's *cache-reuse* decisions
 * (see `createNotebookSession`). These are **sound for caching, one-directional**:
 * they may report two genuinely-equal values as unequal (a false negative just
 * skips a reuse and re-folds — always correct, only slower), but must NEVER
 * report two different values as equal (a false positive would splice a stale
 * line into the result). Deliberately conservative choices below (ordered unit
 * terms, `Object.is` for numerics) trade the odd missed reuse for that safety.
 *
 * Not exported from the engine's public surface (`index.ts`) — an internal
 * optimisation detail of the document fold.
 */
export function valuesEqual(a: Value, b: Value): boolean {
  // Untouched env vars share their Value reference across snapshots (an
  // Environment only replaces a name's Value on assignment; `snapshot()` copies
  // references, not values), so this fast path resolves the common case and deep
  // comparison only runs on freshly-recreated values.
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "number":
    case "percent":
      // `Object.is`, not `===`: NaN≡NaN is safe here (error/NaN propagation is
      // deterministic, so an equal fold produces the same NaN), and 0≢−0 is the
      // conservative call (they can format differently, so never claim equal).
      return Object.is(a.value, (b as typeof a).value);
    case "money": {
      const other = b as typeof a;
      return Object.is(a.value, other.value) && a.currency === other.currency;
    }
    case "datetime":
      return Object.is(a.epochMs, (b as typeof a).epochMs);
    case "duration": {
      const other = b as typeof a;
      return Object.is(a.ms, other.ms) && durationUnitsEqual(a.unit, other.unit);
    }
    case "quantity": {
      const other = b as typeof a;
      return (
        Object.is(a.value, other.value) &&
        // Reuse the engine's own notion of dimension equality (absent key ≡ 0),
        // so `{length:1}` ≡ `{length:1, time:0}` exactly as the evaluator sees it.
        dimensionsEqual(a.dimension, other.dimension) &&
        displayUnitsEqual(a.unit, other.unit)
      );
    }
    case "error": {
      const other = b as typeof a;
      return a.code === other.code && a.message === other.message;
    }
  }
}

/** Two duration display units — equal when both absent, else field-wise. */
function durationUnitsEqual(
  a: DurationDisplayUnit | undefined,
  b: DurationDisplayUnit | undefined,
): boolean {
  if (a === b) return true; // both undefined, or the same reference
  if (a === undefined || b === undefined) return false;
  return a.name === b.name && a.plural === b.plural && Object.is(a.unitMs, b.unitMs);
}

/**
 * Two display units. `factor` plus an **order-sensitive** term list (`name` +
 * `exponent`): comparing term order is a false-negative source at worst (a
 * reordered-but-equivalent unit skips reuse), never a false positive, which is
 * exactly the trade this whole module makes.
 */
function displayUnitsEqual(a: DisplayUnit, b: DisplayUnit): boolean {
  if (a === b) return true;
  if (!Object.is(a.factor, b.factor)) return false;
  if (a.terms.length !== b.terms.length) return false;
  return a.terms.every(
    (term, i) => term.name === b.terms[i].name && term.exponent === b.terms[i].exponent,
  );
}

/** Two env snapshots — the same key set with `valuesEqual` per key. */
export function envSnapshotsEqual(
  a: Record<string, Value>,
  b: Record<string, Value>,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const key of aKeys) {
    const bv = b[key];
    // A snapshot value is never `undefined`, so `undefined` means the key is
    // absent in `b` — a different key set, so not equal.
    if (bv === undefined || !valuesEqual(a[key], bv)) return false;
  }
  return true;
}

/** Two block accumulators — same length, pairwise `valuesEqual`. */
export function blocksEqual(a: Value[], b: Value[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((value, i) => valuesEqual(value, b[i]));
}
