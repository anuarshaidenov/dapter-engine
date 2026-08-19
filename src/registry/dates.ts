/**
 * The date registry — the extensibility seam for Phase 4, sibling of units /
 * currencies / functions. It owns three pieces of *data + pure construction*,
 * none of which touch the lexer or grammar:
 *
 *  1. Relative-date keywords (`today` / `tomorrow` / `yesterday` / `now`),
 *     resolved against an **injected** `now` (epoch ms, UTC). The engine never
 *     reads the system clock — `now` is data threaded in from the call site, the
 *     same discipline currencies use for exchange rates (DESIGN → decisions).
 *  2. Duration units (`day` / `week`), each a fixed number of milliseconds. The
 *     parser asks `isDurationUnit` of the identifier trailing a number, exactly
 *     as it asks `isUnit` / `isCurrency` — the lexer stays dumb.
 *  3. `utcDate`, the explicit-date constructor backing the `date(y, m, d)`
 *     function (registry/functions.ts).
 *
 * Months and years use an **average** (Gregorian) length: a calendar month is
 * not a fixed number of milliseconds (Feb ≠ Jan), so these are approximations.
 * That makes conversions like `1 month in days` (→ 30.44 days) and `1 year in
 * months` (→ 12 months) exact-feeling, while date math (`today + 1 month`) lands
 * ~30.44 days on rather than the same date next month — a deliberate trade-off
 * (DESIGN → Phase 4 decisions). True calendar arithmetic would need a
 * calendar-component duration; until then the average is the pragmatic choice.
 */

const MS_PER_DAY = 86_400_000;
// Gregorian mean year (365.2425 days) and its twelfth — the average month. These
// are the lengths months/years convert by; see the header on why they're averages.
const MS_PER_YEAR = 365.2425 * MS_PER_DAY;
const MS_PER_MONTH = MS_PER_YEAR / 12;

/**
 * The UTC midnight at the start of the day containing `epochMs`. Epoch 0 is
 * 1970-01-01T00:00:00Z and UTC days are exactly `MS_PER_DAY` apart, so flooring
 * to a multiple of `MS_PER_DAY` lands on UTC midnight — no `Date` object needed.
 */
function startOfUtcDay(epochMs: number): number {
  return Math.floor(epochMs / MS_PER_DAY) * MS_PER_DAY;
}

/**
 * Resolve a relative-date keyword to an epoch-ms instant, or `undefined` if the
 * word isn't one. `today`/`tomorrow`/`yesterday` are UTC calendar days (midnight);
 * `now` is the exact injected instant.
 *
 * When `now` is `undefined` (no clock injected) every keyword returns
 * `undefined`, so the evaluator treats them as ordinary unknown identifiers —
 * a lone `today` reads as prose, `today` inside an expression errors. The engine
 * thus has *no* ambient time; the UI injects a real `now`, tests inject a fixed
 * one. Resolution is env-first elsewhere, so a user's `today = 5` still shadows.
 */
export function lookupRelativeDate(
  name: string,
  now: number | undefined,
): number | undefined {
  if (now === undefined) return undefined;
  switch (name.toLowerCase()) {
    case "now":
    case "сейчас":
      return now;
    case "today":
    case "сегодня":
      return startOfUtcDay(now);
    case "tomorrow":
    case "завтра":
      return startOfUtcDay(now) + MS_PER_DAY;
    case "yesterday":
    case "вчера":
      return startOfUtcDay(now) - MS_PER_DAY;
    default:
      return undefined;
  }
}

// Lowercased; `isRelativeDateWord` lowercases the query, so words resolve
// case-insensitively. Russian: сейчас/сегодня/завтра/вчера are additive.
const RELATIVE_WORDS = new Set([
  "now",
  "today",
  "tomorrow",
  "yesterday",
  "сейчас",
  "сегодня",
  "завтра",
  "вчера",
]);

/** Whether `name` is a relative-date keyword — used by the highlighter. */
export function isRelativeDateWord(name: string): boolean {
  return RELATIVE_WORDS.has(name.toLowerCase());
}

export interface DurationUnit {
  /** Canonical singular display name, e.g. "month" — shown for a magnitude of 1. */
  name: string;
  /** Plural display name, e.g. "months" — shown for any other magnitude. */
  plural: string;
  /** Alternative spellings that resolve to the same unit. */
  aliases: string[];
  /** Milliseconds in one of this unit. */
  ms: number;
}

// Sub-day spans are time-dimension *quantities* (`s` / `min` / `h` in
// registry/units.ts, needed for speeds like `m/s`); a pure time-quantity coerces
// to a duration in date arithmetic (operations.ts), so `5 hours` interoperates
// with `3 days` without `hour` needing to live here too. day/week are exact;
// month/year are averages (see header) — fine for conversions, approximate in
// date math.
const DURATION_UNITS: DurationUnit[] = [
  // Russian declensions are additive: день/дня/дней (after 1 / 2–4 / 5+),
  // неделя/недели/недель/неделю, месяц/месяца/месяцев, год/года/лет — each also
  // carrying the prepositional plural (днях/неделях/месяцах/годах), the form
  // that follows the conversion keyword `в` ("90 дней в неделях").
  {
    name: "day",
    plural: "days",
    aliases: ["days", "день", "дня", "дни", "дней", "днях"],
    ms: MS_PER_DAY,
  },
  {
    name: "week",
    plural: "weeks",
    aliases: ["weeks", "неделя", "недели", "недель", "неделю", "неделях"],
    ms: MS_PER_DAY * 7,
  },
  {
    name: "month",
    plural: "months",
    aliases: ["months", "месяц", "месяца", "месяцы", "месяцев", "месяцах"],
    ms: MS_PER_MONTH,
  },
  {
    name: "year",
    plural: "years",
    aliases: ["years", "год", "года", "годы", "лет", "годах"],
    ms: MS_PER_YEAR,
  },
];

// Lowercased keys + lowercased lookups → case-insensitive, matching units.
const BY_NAME = new Map<string, DurationUnit>();
for (const def of DURATION_UNITS) {
  BY_NAME.set(def.name.toLowerCase(), def);
  for (const alias of def.aliases) BY_NAME.set(alias.toLowerCase(), def);
}

/** Resolve a duration-unit name or alias to its definition (case-insensitive). */
export function lookupDurationUnit(name: string): DurationUnit | undefined {
  return BY_NAME.get(name.toLowerCase());
}

/** Whether `name` is a registered duration unit — the question the parser asks. */
export function isDurationUnit(name: string): boolean {
  return BY_NAME.has(name.toLowerCase());
}

/**
 * Construct the epoch-ms instant for an explicit calendar date, backing
 * `date(y, m, d)`. UTC, with a **1-based** month (natural for users), so
 * `date(2024, 1, 15)` is 15 Jan 2024. `Date.UTC` is a pure computation (no clock
 * read), unlike the forbidden `Date.now()` / argless `new Date()`.
 */
export function utcDate(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day);
}
