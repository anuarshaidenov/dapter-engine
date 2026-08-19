import { lookupCurrency } from "../registry/currencies.js";
import type { FormattedValue } from "../types.js";
import type { DisplayUnit, UnitTerm, Value } from "./value.js";

/** Turns a Value into the string shown in the results gutter. */
export function formatValue(value: Value): FormattedValue {
  switch (value.kind) {
    case "number":
      return { text: formatNumber(value.value), copyText: plainNumber(value.value), kind: "number" };
    case "quantity": {
      // `value` is in base units; divide by the display unit's factor to get the
      // magnitude in the unit the user is actually looking at.
      const magnitude = value.value / value.unit.factor;
      return {
        text: `${formatQuantity(magnitude)} ${formatUnit(value.unit)}`,
        copyText: plainNumber(magnitude),
        kind: "quantity",
      };
    }
    case "percent":
      return { text: `${formatNumber(value.value)}%`, copyText: plainNumber(value.value), kind: "percent" };
    case "money":
      return {
        text: formatMoney(value.value, value.currency),
        copyText: plainNumber(value.value),
        kind: "money",
      };
    case "datetime":
      return { text: formatDatetime(value.epochMs), kind: "datetime" };
    case "duration": {
      // A preferred display unit (a literal like `1 month`, or a conversion like
      // `90 days in months`) renders as a single magnitude in that unit; copyText
      // is then that bare magnitude. Otherwise the span renders compound.
      if (value.unit) {
        const magnitude = value.ms / value.unit.unitMs;
        const name = Math.abs(magnitude) === 1 ? value.unit.name : value.unit.plural;
        return { text: `${formatQuantity(magnitude)} ${name}`, copyText: plainNumber(magnitude), kind: "duration" };
      }
      return { text: formatDuration(value.ms), kind: "duration" };
    }
    case "error":
      return { text: value.message, kind: "error" };
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A datetime renders as a UTC calendar date — `Jan 15, 2024` — dropping the
 * time of day (Phase 4 is a date calculator, not a clock). UTC keeps it
 * reproducible; a localised display would need an injected offset (deferred).
 * `new Date(epochMs)` is pure (an explicit instant in, no clock read).
 */
function formatDatetime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return "Invalid date";
  const d = new Date(epochMs);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

const MS_PER = { day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1_000 } as const;
const DURATION_UNITS: [number, string, string][] = [
  [MS_PER.day, "day", "days"],
  [MS_PER.hour, "hour", "hours"],
  [MS_PER.minute, "minute", "minutes"],
  [MS_PER.second, "second", "seconds"],
];

/**
 * A duration renders compound and pluralised, largest unit first: `3 days`,
 * `1 day 12 hours`, `1 minute 30 seconds`. Days are the largest unit shown —
 * weeks are deliberately not auto-promoted, so `3 days + 4 days` reads as
 * `7 days`, not `1 week` (DESIGN → Phase 4 decisions). Sub-second noise is
 * rounded away; a negative span (an earlier date minus a later one) leads
 * with `-`.
 */
function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return ms > 0 ? "∞" : "-∞";
  const sign = ms < 0 ? "-" : "";
  let rem = Math.round(Math.abs(ms) / MS_PER.second) * MS_PER.second; // drop sub-second
  if (rem === 0) return "0 seconds";

  const parts: string[] = [];
  for (const [unitMs, singular, plural] of DURATION_UNITS) {
    const n = Math.floor(rem / unitMs);
    if (n > 0) {
      parts.push(`${n} ${n === 1 ? singular : plural}`);
      rem -= n * unitMs;
    }
  }
  return sign + parts.join(" ");
}

/**
 * Money renders with its currency symbol, exactly 2 decimals, and thousands
 * grouping (`$1,250.00`, `-$50.00`). The 2-decimal rounding is also where money
 * precision lives for Phase 3 — it absorbs float noise so `$0.10 + $0.20` reads
 * as `$0.30` (DESIGN → decimal precision). The sign leads the symbol.
 *
 * Code-only currencies have no unique glyph, so their symbol is the ISO code
 * (`CHF`, `CNY`); those are set off from the number with a space (`CHF 100.00`),
 * while glyph symbols stay tight to it (`$100.00`, `₸5,000.00`).
 */
function formatMoney(amount: number, currency: string): string {
  const symbol = lookupCurrency(currency)?.symbol ?? "";
  const sep = /[a-z]/i.test(symbol) ? " " : "";
  if (!Number.isFinite(amount)) return `${symbol}${sep}${amount > 0 ? "∞" : "-∞"}`;
  const sign = amount < 0 ? "-" : "";
  const magnitude = Math.abs(amount).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${symbol}${sep}${magnitude}`;
}

// The copy-to-clipboard form of a number: the same float-noise trimming as the
// display path, but bare — no thousands grouping — so the pasted value is a
// clean machine-readable number ("1000000", not "1,000,000"; "0.3", not "0.30").
function plainNumber(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? "∞" : "-∞";
  return String(Math.round(n * 1e10) / 1e10);
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? "∞" : "-∞";
  // Trim binary-float noise (e.g. 0.1 + 0.2) while keeping integers exact and
  // avoiding scientific notation for everyday magnitudes. This is display-only
  // rounding; true decimal precision is a Phase 3 concern handled in the Value
  // layer, not here.
  const rounded = Math.round(n * 1e10) / 1e10;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 10 });
}

// Converted quantities are rarely exact (100 km in mi = 62.137…), so they show
// at most 3 decimals. This is a deliberate display choice for Phase 2 (precision
// is otherwise out of scope); rounding here also absorbs float noise so
// "10 km + 5 m" reads cleanly as "10.005 km".
function formatQuantity(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? "∞" : "-∞";
  return n.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

/**
 * Renders a (possibly compound) display unit: "km", "m/s", "m^2". Positive-power
 * terms form the numerator, negative-power terms the denominator. Minimal by
 * design — fuller normalisation/ordering can wait (DESIGN → roadmap).
 */
function formatUnit(unit: DisplayUnit): string {
  const numerator = unit.terms.filter((t) => t.exponent > 0);
  const denominator = unit.terms.filter((t) => t.exponent < 0);

  const top = numerator.length ? numerator.map(formatTerm).join("·") : "1";
  if (denominator.length === 0) return top;

  const bottom = denominator.map((t) => formatTerm({ name: t.name, exponent: -t.exponent })).join("·");
  return `${top}/${bottom}`;
}

function formatTerm(term: UnitTerm): string {
  return term.exponent === 1 ? term.name : `${term.name}^${term.exponent}`;
}
