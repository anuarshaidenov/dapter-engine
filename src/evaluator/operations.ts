import type { AggregateKind } from "../registry/aggregates.js";
import { convertCurrency, lookupCurrency, type ExchangeRates } from "../registry/currencies.js";
import { lookupDurationUnit } from "../registry/dates.js";
import { lookupFunction } from "../registry/functions.js";
import { lookupUnit, lookupUnitPower } from "../registry/units.js";
import {
  addDimensions,
  datetimeValue,
  dimensionsEqual,
  durationValue,
  errorValue,
  isDimensionless,
  isError,
  moneyValue,
  negateDimension,
  numberValue,
  percentValue,
  quantityValue,
  scaleDimension,
  subDimensions,
  type DisplayUnit,
  type Dimension,
  type UnitTerm,
  type Value,
} from "../values/value.js";

type Quantity = Extract<Value, { kind: "quantity" }>;
type Money = Extract<Value, { kind: "money" }>;

/**
 * The semantic core: how two already-evaluated values combine under a binary
 * operator. This is where *meaning* lives — what `10 km + 5 m`, `6 m / 2 s`, or
 * `50 + 20%` produce — decoupled from syntax. Errors short-circuit so one bad
 * sub-expression taints only the value it flows into, never the whole document.
 */
export function applyBinary(op: string, left: Value, right: Value, rates: ExchangeRates): Value {
  if (isError(left)) return left;
  if (isError(right)) return right;

  // Percent is relative: it must be resolved against the value it modifies
  // before plain arithmetic applies, so handle any percent operand first.
  if (left.kind === "percent" || right.kind === "percent") {
    return percentOp(op, left, right);
  }

  // Money next: it has its own currency-aware rules (`$50 + $20`, `$50 * 3`,
  // cross-currency conversion via `rates`) distinct from plain numbers.
  if (left.kind === "money" || right.kind === "money") {
    return moneyOp(op, left, right, rates);
  }

  // Dates & durations. Placed before the quantity branch because a time-quantity
  // (`5 hours`) is duration-compatible: dateOp coerces it, so it must intercept
  // any combination involving a datetime or duration first. Two time-quantities
  // with no date/duration partner fall through to quantityOp (`5 h + 2 h = 7 h`).
  if (
    left.kind === "datetime" ||
    right.kind === "datetime" ||
    left.kind === "duration" ||
    right.kind === "duration"
  ) {
    return dateOp(op, left, right);
  }

  if (left.kind === "number" && right.kind === "number") {
    return numberOp(op, left.value, right.value);
  }

  if (left.kind === "quantity" || right.kind === "quantity") {
    return quantityOp(op, left, right);
  }

  return errorValue("type-mismatch", `Can't apply '${op}' to those values`);
}

/**
 * Reduces a block of preceding line values into an aggregate — the value an
 * aggregate word (`sum`/`total`, `average`/`avg`, `prev`/`previous`) resolves to.
 * `block` is the result-bearing values of the lines above, back to the last blank
 * line, oldest first (assembled by the document fold).
 *
 * Summing **reuses `applyBinary("+")`**, so there is no special casing: a block of
 * compatible quantities folds like a chain of `+`, a bare number joins a quantity
 * block via the same "adopt the unit" rule, and an incompatible block (a length
 * and a mass, a quantity and money) yields the very `type-mismatch` a manual `+`
 * would — short-circuited the moment two operands clash. `average` divides that
 * sum by the count (reusing `/`); `prev` is simply the last value. An **empty
 * block returns `undefined`**, so the word doesn't resolve and the line stays
 * prose — the aggregate analogue of a lone `today` with no clock injected.
 */
export function aggregateValue(kind: AggregateKind, block: Value[], rates: ExchangeRates): Value | undefined {
  if (block.length === 0) return undefined;
  if (kind === "prev") return block[block.length - 1];
  // reduce with no seed folds from block[0], so a single value sums to itself.
  const sum = block.reduce((acc, value) => applyBinary("+", acc, value, rates));
  if (kind === "sum") return sum;
  return applyBinary("/", sum, numberValue(block.length), rates); // average
}

export function applyUnary(op: string, operand: Value): Value {
  if (isError(operand)) return operand;
  const negate = op === "-";
  switch (operand.kind) {
    case "number":
      return numberValue(negate ? -operand.value : operand.value);
    case "quantity":
      return quantityValue(negate ? -operand.value : operand.value, operand.dimension, operand.unit);
    case "percent":
      return percentValue(negate ? -operand.value : operand.value);
    case "money":
      return moneyValue(negate ? -operand.value : operand.value, operand.currency);
    case "duration":
      return durationValue(negate ? -operand.ms : operand.ms, operand.unit);
    // `datetime` falls through: negating an instant is meaningless → error.
    default:
      return errorValue("type-mismatch", `Can't apply '${op}' to that value`);
  }
}

/**
 * Resolves a unit name to how it renders and scales — its dimension plus a
 * single-term DisplayUnit. Handles both a plain unit (exponent 1) and a
 * cubic-prefixed length unit (exponent 3, e.g. `cbm` / `cucm` → a `{ length: 3 }`
 * volume rendering as `m^3` / `cm^3`), reusing the exponent machinery the
 * compound-unit path (`m * m`) already relies on. Shared by makeQuantity and
 * applyConversion so a unit means the same thing however it enters the engine.
 */
function unitDisplayFor(unitName: string): { dimension: Dimension; unit: DisplayUnit } | undefined {
  const power = lookupUnitPower(unitName);
  if (!power) return undefined;
  const { def, exponent } = power;
  const factor = Math.pow(def.factor, exponent);
  return {
    dimension: scaleDimension(def.dimension, exponent),
    unit: { terms: [{ name: def.name, exponent }], factor },
  };
}

/** Builds a quantity from a magnitude and a unit name (the `<number> <unit>` rule). */
export function makeQuantity(magnitude: Value, unitName: string): Value {
  if (isError(magnitude)) return magnitude;
  if (magnitude.kind !== "number") {
    return errorValue("type-mismatch", "A unit can only attach to a number");
  }
  const display = unitDisplayFor(unitName);
  if (!display) return errorValue("unknown-unit", `Unknown unit '${unitName}'`);
  return quantityValue(magnitude.value * display.unit.factor, display.dimension, display.unit);
}

/** Wraps a number into a percentage (the `%` postfix). */
export function makePercent(value: Value): Value {
  if (isError(value)) return value;
  if (value.kind !== "number") {
    return errorValue("type-mismatch", "'%' expects a number");
  }
  return percentValue(value.value);
}

/** Builds money from an amount and a currency symbol/code (`$50`, `50 usd`). */
export function makeMoney(amount: Value, currencyText: string): Value {
  if (isError(amount)) return amount;
  if (amount.kind !== "number") {
    return errorValue("type-mismatch", "A currency can only attach to a number");
  }
  const def = lookupCurrency(currencyText);
  // Defensive: the parser only forms a money node from a registered glyph/code,
  // so this branch isn't reachable through normal parsing.
  if (!def) return errorValue("type-mismatch", `Unknown currency '${currencyText}'`);
  return moneyValue(amount.value, def.code);
}

/** Builds a duration from a magnitude and a duration unit (`3 days`, `2 weeks`). */
export function makeDuration(magnitude: Value, unitName: string): Value {
  if (isError(magnitude)) return magnitude;
  if (magnitude.kind !== "number") {
    return errorValue("type-mismatch", "A duration unit can only attach to a number");
  }
  const def = lookupDurationUnit(unitName);
  // Defensive: the parser only forms a duration node from a registered unit.
  if (!def) return errorValue("unknown-unit", `Unknown duration unit '${unitName}'`);
  // Carry the unit the user typed so `1 month` renders as "1 month", not the
  // compound breakdown ("30 days 10 hours …"). Computed spans drop it (compound).
  return durationValue(magnitude.value * def.ms, { name: def.name, plural: def.plural, unitMs: def.ms });
}

/** Function call (`round(x)`, `min(a, b)`): resolve the name in the registry. */
export function applyCall(name: string, args: Value[]): Value {
  const def = lookupFunction(name);
  // Resolve the name before looking at args, so an unknown function reports
  // itself rather than masking behind an argument error.
  if (!def) return errorValue("unknown-function", `Unknown function '${name}'`);
  for (const arg of args) if (isError(arg)) return arg;
  if (args.length < def.arity.min || args.length > def.arity.max) {
    return errorValue("type-mismatch", `${def.name}() got ${args.length} argument(s)`);
  }
  return def.impl(args);
}

/**
 * Converts a value to another unit (the `in`/`to`/`as` keywords). The target may
 * be:
 *  - a **duration unit** (`day`/`week`/`month`/`year`) — show a time-like value
 *    (a duration, or a time-quantity like `48 hours`, coerced) in that single
 *    unit, e.g. `1 month in days` → "30.437 days", `1 year in months` → "12
 *    months". month/year use an average length (registry/dates.ts).
 *  - a **unit** — convert a same-dimension quantity (the stored base value is
 *    unchanged, only the display unit swaps, so `1 kg in g` keeps 1000 g), or a
 *    duration into a time unit (`1 day in hours` → "24 h").
 *  - a **currency** — convert money via the injected `rates` (`100 usd in eur`).
 */
export function applyConversion(value: Value, targetName: string, rates: ExchangeRates): Value {
  if (isError(value)) return value;

  // Duration-unit target: render a time-like span in that single unit. asDuration
  // accepts a duration or a pure time-quantity, so `48 hours in days` works too.
  const durationDef = lookupDurationUnit(targetName);
  if (durationDef) {
    const ms = asDuration(value);
    if (ms === null) return errorValue("type-mismatch", `Can't convert that to ${durationDef.name}`);
    return durationValue(ms, { name: durationDef.name, plural: durationDef.plural, unitMs: durationDef.ms });
  }

  const unitTarget = unitDisplayFor(targetName);
  if (unitTarget) {
    // A duration converts into a *time* unit (`1 day in hours`): reinterpret its
    // ms as a time-dimension quantity (base seconds) carrying the requested
    // display unit. Length/mass/volume targets can't take a duration.
    if (value.kind === "duration") {
      if (!dimensionsEqual(unitTarget.dimension, { time: 1 })) {
        return errorValue("type-mismatch", `Can't convert to incompatible unit '${targetName}'`);
      }
      return quantityValue(value.ms / 1000, { time: 1 }, unitTarget.unit);
    }
    if (value.kind !== "quantity") {
      return errorValue("type-mismatch", `Can't convert that to ${targetName}`);
    }
    // Same-dimension check covers volume↔volume (`20 cu cm in ml`) for free: a
    // cubic-cm input and `ml` are both `{ length: 3 }`.
    if (!dimensionsEqual(value.dimension, unitTarget.dimension)) {
      return errorValue("type-mismatch", `Can't convert to incompatible unit '${targetName}'`);
    }
    return quantityValue(value.value, value.dimension, unitTarget.unit);
  }

  const currencyDef = lookupCurrency(targetName);
  if (currencyDef) {
    if (value.kind !== "money") {
      return errorValue("type-mismatch", `Can't convert that to ${currencyDef.code}`);
    }
    return convertMoney(value, currencyDef.code, rates);
  }

  return errorValue("unknown-unit", `Unknown unit '${targetName}'`);
}

function numberOp(op: string, a: number, b: number): Value {
  switch (op) {
    case "+":
      return numberValue(a + b);
    case "-":
      return numberValue(a - b);
    case "*":
      return numberValue(a * b);
    case "/":
      if (b === 0) return errorValue("division-by-zero", "Division by zero");
      return numberValue(a / b);
    case "^":
      return numberValue(Math.pow(a, b));
    default:
      return errorValue("syntax", `Unknown operator '${op}'`);
  }
}

/**
 * Quantity arithmetic via dimensional analysis. Decisions made explicit here
 * (and in DESIGN): a same-dimension `+`/`-` keeps the **left** operand's display
 * unit; `*`/`/` build a compound unit from both operands and collapse to a plain
 * number when the dimensions fully cancel.
 */
function quantityOp(op: string, left: Value, right: Value): Value {
  switch (op) {
    case "+":
    case "-": {
      // A bare number adopts the quantity's unit (Numi-style: "2 km + 2 = 4 km"),
      // mirroring the money rule ("$400 + 20 = $420"). The number is read in the
      // quantity's *display* unit, so it scales to base by that unit's factor
      // before combining; the result keeps the quantity's unit and dimension.
      if (left.kind === "quantity" && right.kind === "number") {
        const addend = right.value * left.unit.factor;
        const sum = op === "+" ? left.value + addend : left.value - addend;
        return quantityValue(sum, left.dimension, left.unit);
      }
      if (left.kind === "number" && right.kind === "quantity") {
        const base = left.value * right.unit.factor;
        const sum = op === "+" ? base + right.value : base - right.value;
        return quantityValue(sum, right.dimension, right.unit);
      }
      if (left.kind !== "quantity" || right.kind !== "quantity") {
        return errorValue("type-mismatch", `Can't apply '${op}' to those values`);
      }
      if (!dimensionsEqual(left.dimension, right.dimension)) {
        return errorValue("type-mismatch", "Incompatible units");
      }
      const sum = op === "+" ? left.value + right.value : left.value - right.value;
      return quantityValue(sum, left.dimension, left.unit);
    }
    case "*": {
      if (left.kind === "quantity" && right.kind === "number") return scaleQuantity(left, right.value);
      if (left.kind === "number" && right.kind === "quantity") return scaleQuantity(right, left.value);
      if (left.kind === "quantity" && right.kind === "quantity") {
        return compound(
          left.value * right.value,
          addDimensions(left.dimension, right.dimension),
          combineUnits(left.unit, right.unit, 1),
        );
      }
      return errorValue("type-mismatch", "Can't multiply those values");
    }
    case "/": {
      if (left.kind === "quantity" && right.kind === "number") {
        if (right.value === 0) return errorValue("division-by-zero", "Division by zero");
        return scaleQuantity(left, 1 / right.value);
      }
      if (left.kind === "number" && right.kind === "quantity") {
        if (right.value === 0) return errorValue("division-by-zero", "Division by zero");
        return compound(left.value / right.value, negateDimension(right.dimension), invertUnit(right.unit));
      }
      if (left.kind === "quantity" && right.kind === "quantity") {
        if (right.value === 0) return errorValue("division-by-zero", "Division by zero");
        return compound(
          left.value / right.value,
          subDimensions(left.dimension, right.dimension),
          combineUnits(left.unit, right.unit, -1),
        );
      }
      return errorValue("type-mismatch", "Can't divide those values");
    }
    default:
      return errorValue("type-mismatch", `Can't apply '${op}' to a quantity`);
  }
}

/**
 * Percentage semantics. A percent is a relative ratio, so its meaning depends on
 * what it is combined with (DESIGN → open decisions):
 * - `x + p%` / `x - p%`  → a markup/discount of the base x   (50 + 20% = 60)
 * - `x * p%` (either order) and `p% of x` → the fraction of x (300 * 20% = 60)
 * - both operands percent → percent-of-percent / sum / difference
 * - `p% of`/`*` a quantity scales the quantity (20% of 10 km = 2 km)
 *
 * In `+`/`-` the percent must be the right operand (the discount position);
 * `p% + 50` is rejected because the base it applies to is ambiguous.
 */
function percentOp(op: string, left: Value, right: Value): Value {
  switch (op) {
    case "of": {
      if (left.kind !== "percent") {
        return errorValue("type-mismatch", "'of' expects a percentage on the left");
      }
      const f = left.value / 100;
      if (right.kind === "number") return numberValue(f * right.value);
      if (right.kind === "quantity") return scaleQuantity(right, f);
      if (right.kind === "money") return scaleMoney(right, f);
      if (right.kind === "percent") return percentValue(f * right.value);
      return errorValue("type-mismatch", "Can't take a percentage of that");
    }
    case "+":
    case "-": {
      const sign = op === "+" ? 1 : -1;
      if (left.kind === "percent" && right.kind === "percent") {
        return percentValue(left.value + sign * right.value);
      }
      if (right.kind === "percent") {
        const f = 1 + sign * (right.value / 100);
        if (left.kind === "number") return numberValue(left.value * f);
        if (left.kind === "quantity") return scaleQuantity(left, f);
        if (left.kind === "money") return scaleMoney(left, f);
      }
      return errorValue("type-mismatch", `Can't apply '${op}' to those values`);
    }
    case "*": {
      if (left.kind === "percent" && right.kind === "percent") {
        return percentValue((left.value / 100) * right.value);
      }
      if (left.kind === "percent") return scaleByPercent(left.value, right);
      if (right.kind === "percent") return scaleByPercent(right.value, left);
      return errorValue("type-mismatch", "Can't multiply those values");
    }
    case "/": {
      // Only "scale a percentage down" is well-defined here (50% / 2 = 25%).
      if (left.kind === "percent" && right.kind === "number") {
        if (right.value === 0) return errorValue("division-by-zero", "Division by zero");
        return percentValue(left.value / right.value);
      }
      return errorValue("type-mismatch", "Can't divide those values");
    }
    default:
      return errorValue("type-mismatch", `Can't apply '${op}' to a percentage`);
  }
}

/** `percent * value`: the fraction of a number, quantity, or money amount. */
function scaleByPercent(percent: number, other: Value): Value {
  const f = percent / 100;
  if (other.kind === "number") return numberValue(f * other.value);
  if (other.kind === "quantity") return scaleQuantity(other, f);
  if (other.kind === "money") return scaleMoney(other, f);
  return errorValue("type-mismatch", "Can't apply a percentage to that");
}

function scaleQuantity(q: Quantity, factor: number): Value {
  return quantityValue(q.value * factor, q.dimension, q.unit);
}

function scaleMoney(m: Money, factor: number): Value {
  return moneyValue(m.value * factor, m.currency);
}

/**
 * Money arithmetic. Currency-aware and distinct from quantities (money keeps its
 * own currency rather than a base unit), per DESIGN → decisions:
 * - `money ± money` → adopt the **left** currency, converting the right via the
 *   injected `rates` (a missing rate is a `type-mismatch`).
 * - `money * number` / `money / number` → money; `money / money` → a plain ratio.
 */
function moneyOp(op: string, left: Value, right: Value, rates: ExchangeRates): Value {
  switch (op) {
    case "+":
    case "-": {
      // A bare number takes the money's currency (Numi-style: "$400 + 20 = $420").
      if (left.kind === "money" && right.kind === "number") {
        return moneyValue(op === "+" ? left.value + right.value : left.value - right.value, left.currency);
      }
      if (left.kind === "number" && right.kind === "money") {
        return moneyValue(op === "+" ? left.value + right.value : left.value - right.value, right.currency);
      }
      if (left.kind === "money" && right.kind === "money") {
        const converted = convertMoney(right, left.currency, rates);
        if (converted.kind !== "money") return converted; // an exchange-rate error
        const sum = op === "+" ? left.value + converted.value : left.value - converted.value;
        return moneyValue(sum, left.currency);
      }
      return errorValue("type-mismatch", `Can't apply '${op}' to money and that`);
    }
    case "*": {
      if (left.kind === "money" && right.kind === "number") return scaleMoney(left, right.value);
      if (left.kind === "number" && right.kind === "money") return scaleMoney(right, left.value);
      // money * money has no meaning (what's "dollars squared"?).
      return errorValue("type-mismatch", "Can't multiply those values");
    }
    case "/": {
      if (left.kind === "money" && right.kind === "number") {
        if (right.value === 0) return errorValue("division-by-zero", "Division by zero");
        return scaleMoney(left, 1 / right.value);
      }
      if (left.kind === "money" && right.kind === "money") {
        const converted = convertMoney(right, left.currency, rates);
        if (converted.kind !== "money") return converted; // an exchange-rate error
        if (converted.value === 0) return errorValue("division-by-zero", "Division by zero");
        // Same currency cancels → a dimensionless ratio ("$10 / $2 = 5").
        return numberValue(left.value / converted.value);
      }
      return errorValue("type-mismatch", "Can't divide those values");
    }
    default:
      return errorValue("type-mismatch", `Can't apply '${op}' to money`);
  }
}

/**
 * Date & duration arithmetic, the semantic core of Phase 4. A `datetime` is an
 * instant and a `duration` a span, so only some combinations make sense:
 * - `datetime ± duration → datetime`   (`today + 3 days`)
 * - `datetime - datetime → duration`   (the gap between two dates)
 * - `duration ± duration → duration`, `duration * / number → duration`,
 *   `duration / duration → number`
 * Nonsense — `datetime + datetime`, `datetime * n`, `duration / datetime` —
 * is a `type-mismatch`. A pure time-quantity (`5 hours`) is accepted anywhere a
 * duration is, via `asDuration`, so it interoperates with `3 days`.
 */
function dateOp(op: string, left: Value, right: Value): Value {
  const l = asDuration(left);
  const r = asDuration(right);
  switch (op) {
    case "+": {
      if (left.kind === "datetime" && r !== null) return datetimeValue(left.epochMs + r);
      if (l !== null && right.kind === "datetime") return datetimeValue(right.epochMs + l);
      if (l !== null && r !== null) return durationValue(l + r);
      return errorValue("type-mismatch", "Can't add those values");
    }
    case "-": {
      if (left.kind === "datetime" && r !== null) return datetimeValue(left.epochMs - r);
      if (left.kind === "datetime" && right.kind === "datetime") {
        return durationValue(left.epochMs - right.epochMs);
      }
      if (l !== null && r !== null) return durationValue(l - r);
      return errorValue("type-mismatch", "Can't subtract those values");
    }
    case "*": {
      if (l !== null && right.kind === "number") return durationValue(l * right.value);
      if (left.kind === "number" && r !== null) return durationValue(left.value * r);
      return errorValue("type-mismatch", "Can't multiply those values");
    }
    case "/": {
      if (l !== null && right.kind === "number") {
        if (right.value === 0) return errorValue("division-by-zero", "Division by zero");
        return durationValue(l / right.value);
      }
      if (l !== null && r !== null) {
        if (r === 0) return errorValue("division-by-zero", "Division by zero");
        return numberValue(l / r); // two spans cancel → a plain ratio
      }
      return errorValue("type-mismatch", "Can't divide those values");
    }
    default:
      return errorValue("type-mismatch", `Can't apply '${op}' to a date`);
  }
}

/**
 * A value's duration in milliseconds, or `null` if it isn't duration-like. A
 * `duration` is itself; a **pure time-dimension** `quantity` (`5 hours`, stored
 * in base seconds) coerces — this is the bridge that keeps `5 hours` and
 * `3 days` consistent in date math. Anything else (a length, money, a datetime)
 * is `null`, so dateOp rejects it.
 */
function asDuration(v: Value): number | null {
  if (v.kind === "duration") return v.ms;
  if (v.kind === "quantity" && dimensionsEqual(v.dimension, { time: 1 })) return v.value * 1000;
  return null;
}

/** Convert money to `target` currency via injected rates; missing rate → error. */
function convertMoney(m: Money, target: string, rates: ExchangeRates): Value {
  const result = convertCurrency(m.value, m.currency, target, rates);
  if (result === undefined) {
    return errorValue("type-mismatch", `No exchange rate from ${m.currency} to ${target}`);
  }
  return moneyValue(result, target);
}

/** A `*`/`/` result: collapse to a plain number when the dimensions cancel. */
function compound(value: number, dimension: Dimension, unit: DisplayUnit): Value {
  if (isDimensionless(dimension)) return numberValue(value);
  return quantityValue(value, dimension, unit);
}

/** Merge two display units, adding (`sign 1`) or subtracting (`sign -1`) exponents. */
function combineUnits(a: DisplayUnit, b: DisplayUnit, sign: 1 | -1): DisplayUnit {
  const exponentByName = new Map<string, number>();
  for (const t of a.terms) exponentByName.set(t.name, (exponentByName.get(t.name) ?? 0) + t.exponent);
  for (const t of b.terms) exponentByName.set(t.name, (exponentByName.get(t.name) ?? 0) + sign * t.exponent);

  const terms: UnitTerm[] = [];
  for (const [name, exponent] of exponentByName) {
    if (exponent !== 0) terms.push({ name, exponent });
  }
  return { terms, factor: unitFactor(terms) };
}

function invertUnit(u: DisplayUnit): DisplayUnit {
  const terms = u.terms.map((t) => ({ name: t.name, exponent: -t.exponent }));
  return { terms, factor: unitFactor(terms) };
}

/** Combined scale-to-base factor for a set of unit terms: ∏ unitFactor^exponent. */
function unitFactor(terms: UnitTerm[]): number {
  let factor = 1;
  for (const t of terms) {
    const def = lookupUnit(t.name);
    if (def) factor *= Math.pow(def.factor, t.exponent);
  }
  return factor;
}
