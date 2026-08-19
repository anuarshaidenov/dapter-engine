/**
 * The result type system. The union is the seam every feature plugs into: each
 * new value kind (`quantity`, `percent`, `money`, … later `datetime`) is a new
 * variant, with combination rules in evaluator/operations.ts. Because consumers
 * only ever see `Value` (never a raw number), the numeric representation can
 * later swap to a decimal type for money without touching parser, evaluator API,
 * or UI.
 */
export type Value =
  | { kind: "number"; value: number }
  | {
      // A dimensioned number. `value` is stored in **base units** (meter / gram
      // / second), so arithmetic and comparison are unit-agnostic; `unit` only
      // records how to render it (e.g. "km", "m/s"). See DESIGN → value system.
      kind: "quantity";
      value: number;
      dimension: Dimension;
      unit: DisplayUnit;
    }
  | { kind: "percent"; value: number } // 20 means "20%"; a relative ratio, applied by operations
  | {
      // An amount of money. Unlike `quantity`, `value` is kept in the money's
      // **own** `currency` (an ISO-style code, e.g. "USD"), not normalised to a
      // base — conversion needs a specific A→B rate, not a scale to base units.
      // `value` is a plain float: Phase 3 leans on display-rounding (format.ts
      // renders 2 decimals), and a decimal kernel — if ever needed — swaps in
      // here without any consumer changing. See DESIGN → decimal precision.
      kind: "money";
      value: number;
      currency: string;
    }
  // ---- shipped in Phase 4 ----
  // A point in time, stored as epoch milliseconds (UTC). Produced by relative
  // literals (`today`, resolved against an injected `now`) and `date(y, m, d)`.
  // Kept as a raw instant — like `money` keeps its own currency — so date math
  // (`datetime - datetime`, `datetime ± duration`) is plain integer arithmetic.
  | { kind: "datetime"; epochMs: number }
  // A span of time, stored as milliseconds. A *dedicated* value (not a reused
  // time-dimension `quantity`) because durations render pluralised and compound
  // (`3 days`, `1 day 12 hours`) — formatting a `DisplayUnit` can't do. A pure
  // time-quantity (`5 hours`) coerces to a duration in date math (operations.ts),
  // so `5 hours` and `3 days` stay consistent. See DESIGN → Phase 4 decisions.
  //
  // `unit` records a preferred display unit so a literal (`1 month`) or a
  // conversion (`90 days in months`) renders in the single unit the user typed
  // or asked for (`1 month`, `3 months`) instead of the compound breakdown.
  // Absent on computed spans (a sum, a date difference), which stay compound.
  | { kind: "duration"; ms: number; unit?: DurationDisplayUnit }
  | { kind: "error"; code: ErrorCode; message: string };

export type ErrorCode =
  | "unknown-identifier"
  | "syntax"
  | "type-mismatch" // e.g. "1 km + 1 kg"
  | "division-by-zero"
  | "unknown-unit"
  | "unknown-function"; // e.g. "foo(3)"

export function numberValue(value: number): Value {
  return { kind: "number", value };
}

export function quantityValue(value: number, dimension: Dimension, unit: DisplayUnit): Value {
  return { kind: "quantity", value, dimension, unit };
}

export function percentValue(value: number): Value {
  return { kind: "percent", value };
}

export function moneyValue(value: number, currency: string): Value {
  return { kind: "money", value, currency };
}

export function datetimeValue(epochMs: number): Value {
  return { kind: "datetime", epochMs };
}

/**
 * A preferred single-unit rendering for a duration: render `ms / unitMs` of the
 * named unit (`name` for a magnitude of 1, `plural` otherwise) rather than the
 * compound breakdown. Mirrors a DisplayUnit's "remember what the user typed"
 * role, but for the dedicated duration value (which formats itself).
 */
export interface DurationDisplayUnit {
  name: string; // singular, e.g. "month"
  plural: string; // e.g. "months"
  unitMs: number; // milliseconds in one of this unit
}

export function durationValue(ms: number, unit?: DurationDisplayUnit): Value {
  return { kind: "duration", ms, unit };
}

export function errorValue(code: ErrorCode, message: string): Value {
  return { kind: "error", code, message };
}

export function isError(value: Value): value is Extract<Value, { kind: "error" }> {
  return value.kind === "error";
}

// --- Dimensions ------------------------------------------------------------
//
// A dimension is an exponent vector over base dimensions: `{ length: 1 }` is a
// length, `{ length: 1, time: -1 }` is a speed (m/s), `{}` is dimensionless.
// Two quantities add only when their dimensions are equal; multiplication adds
// exponents, division subtracts them. This is the standard dimensional-analysis
// machinery (same idea as js-quantities / mathjs units). Temperature is *not*
// here on purpose — see registry/units.ts.

export type BaseDimension = "length" | "mass" | "time";
export type Dimension = Partial<Record<BaseDimension, number>>;

const BASES: BaseDimension[] = ["length", "mass", "time"];

/** Exponent-wise `a + b` (the dimension of `a * b`), with zeros dropped. */
export function addDimensions(a: Dimension, b: Dimension): Dimension {
  return combineDimensions(a, b, 1);
}

/** Exponent-wise `a - b` (the dimension of `a / b`), with zeros dropped. */
export function subDimensions(a: Dimension, b: Dimension): Dimension {
  return combineDimensions(a, b, -1);
}

export function negateDimension(a: Dimension): Dimension {
  return combineDimensions({}, a, -1);
}

/** Exponent-wise `a * n` (the dimension of `a` raised to `n`), zeros dropped. */
export function scaleDimension(a: Dimension, n: number): Dimension {
  const out: Dimension = {};
  for (const base of BASES) {
    const v = (a[base] ?? 0) * n;
    if (v !== 0) out[base] = v;
  }
  return out;
}

export function dimensionsEqual(a: Dimension, b: Dimension): boolean {
  return BASES.every((base) => (a[base] ?? 0) === (b[base] ?? 0));
}

export function isDimensionless(d: Dimension): boolean {
  return BASES.every((base) => (d[base] ?? 0) === 0);
}

function combineDimensions(a: Dimension, b: Dimension, sign: 1 | -1): Dimension {
  const out: Dimension = {};
  for (const base of BASES) {
    const v = (a[base] ?? 0) + sign * (b[base] ?? 0);
    if (v !== 0) out[base] = v;
  }
  return out;
}

// --- Display units ---------------------------------------------------------
//
// How a quantity renders, kept separate from its `dimension` so the engine can
// preserve the units the user actually typed (`6 km / 2 s` stays "km/s", not
// normalised to base "m/s"). `terms` is the product of unit powers; `factor` is
// their combined scale to base units, so `displayMagnitude = value / factor`.

export interface UnitTerm {
  name: string; // a registry unit name, e.g. "km"
  exponent: number; // 1 for "km", -1 for the "s" in "m/s"
}

export interface DisplayUnit {
  terms: UnitTerm[];
  factor: number;
}
