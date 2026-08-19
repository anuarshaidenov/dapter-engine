import type { Dimension } from "../values/value.js";

/**
 * The unit registry — the extensibility seam for quantities. Adding a unit is a
 * **data entry** here, never a lexer or grammar change (DESIGN → "three stable
 * seams"). Each unit names a `dimension` and a `factor` that scales a magnitude
 * in this unit to the dimension's base unit (meter / gram / second). The lexer
 * stays dumb: `km` is just an `identifier`; the parser asks `isUnitLike` whether
 * the identifier trailing a number is a unit (see the cubic-prefix helpers below).
 *
 * Volume is the length dimension **cubed** (`{ length: 3 }`), so it needs no new
 * base — a volume factor scales to the cubic meter. It is written two ways: a
 * **named** unit below (gallon, cup, …), or any length unit with a **cubic
 * prefix** — `cubic` / `cu` / `cb` — spaced (`20 cu cm`, `30 cubic inches`) or
 * joined (`11 cbm`). The prefix rule lives in `lookupUnitPower` (joined form) and
 * parser.ts (spaced form); both cube the length so it renders as `cm^3`, reusing
 * the same exponent machinery a `m * m * m` product already builds.
 *
 * Temperature is intentionally absent. °C / °F / K convert by an *affine* map
 * (`°F = °C * 9/5 + 32`), not a single scale factor, and adding two temperatures
 * is ambiguous (absolute vs. delta). That doesn't fit this scale-factor model
 * and is deferred to a later phase that gives units an optional offset and
 * special-cases the affine arithmetic. See DESIGN → open decisions.
 */
export interface UnitDefinition {
  /** Canonical display name, e.g. "km". */
  name: string;
  /** Alternative spellings that resolve to the same unit (no canonical form). */
  aliases: string[];
  dimension: Dimension;
  /** Multiply a magnitude in this unit by `factor` to get base units. */
  factor: number;
}

const LENGTH: Dimension = { length: 1 };
const MASS: Dimension = { mass: 1 };
const TIME: Dimension = { time: 1 };
// Volume is length cubed, so its base unit is the cubic meter and every volume
// factor below is expressed in m³ (`1 liter = 0.001 m³`).
const VOLUME: Dimension = { length: 3 };

// Factors are relative to the base unit of each dimension: meter, gram, second.
// Each unit also carries Russian (Cyrillic) aliases — abbreviations and the
// common declensions a user types — alongside the English ones. This includes
// the **prepositional plural** (`метрах`, `милях`, `часах`), the form that
// naturally follows the conversion keyword `в` ("сколько это в милях"); without
// it a phrase like "100 км в милях" wouldn't recognise its target. Aliases are
// additive and resolve case-insensitively (see BY_NAME / lookupUnit below). The
// single-letter Cyrillic abbreviations `м` (metre) shadow magnitude suffixes;
// the lexer's adjacency rule keeps them apart (`10 м` is a quantity, `10м` is
// ten million — see lexer/lexer.ts).
const DEFINITIONS: UnitDefinition[] = [
  // Length — base: meter.
  {
    name: "m",
    aliases: ["meter", "meters", "metre", "metres", "м", "метр", "метра", "метры", "метров", "метрах"],
    dimension: LENGTH,
    factor: 1,
  },
  {
    name: "mm",
    aliases: [
      "millimeter", "millimeters", "millimetre", "millimetres",
      "мм", "миллиметр", "миллиметра", "миллиметры", "миллиметров", "миллиметрах",
    ],
    dimension: LENGTH,
    factor: 0.001,
  },
  {
    name: "cm",
    aliases: [
      "centimeter", "centimeters", "centimetre", "centimetres",
      "см", "сантиметр", "сантиметра", "сантиметры", "сантиметров", "сантиметрах",
    ],
    dimension: LENGTH,
    factor: 0.01,
  },
  {
    name: "km",
    aliases: [
      "kilometer", "kilometers", "kilometre", "kilometres",
      "км", "километр", "километра", "километры", "километров", "километрах",
    ],
    dimension: LENGTH,
    factor: 1000,
  },
  { name: "mi", aliases: ["mile", "miles", "ми", "миля", "мили", "миль", "милях"], dimension: LENGTH, factor: 1609.344 },
  { name: "ft", aliases: ["foot", "feet", "фут", "фута", "футы", "футов", "футах"], dimension: LENGTH, factor: 0.3048 },
  // Inch is `inch`/`inches`, not `in`: bare `in` is reserved as a conversion
  // keyword (registry/keywords.ts), so it can't double as a unit name.
  { name: "inch", aliases: ["inches", "дюйм", "дюйма", "дюймы", "дюймов", "дюймах"], dimension: LENGTH, factor: 0.0254 },

  // Mass — base: gram.
  { name: "g", aliases: ["gram", "grams", "г", "грамм", "грамма", "граммы", "граммов", "граммах"], dimension: MASS, factor: 1 },
  {
    name: "kg",
    aliases: ["kilogram", "kilograms", "кг", "килограмм", "килограмма", "килограммы", "килограммов", "килограммах"],
    dimension: MASS,
    factor: 1000,
  },
  {
    name: "mg",
    aliases: ["milligram", "milligrams", "мг", "миллиграмм", "миллиграмма", "миллиграммы", "миллиграммов", "миллиграммах"],
    dimension: MASS,
    factor: 0.001,
  },
  {
    name: "lb",
    aliases: ["lbs", "pound", "pounds", "фунт", "фунта", "фунты", "фунтов", "фунтах"],
    dimension: MASS,
    factor: 453.59237,
  },
  { name: "oz", aliases: ["ounce", "ounces", "унция", "унции", "унций", "унциях"], dimension: MASS, factor: 28.349523125 },

  // Time — base: second.
  {
    name: "s",
    aliases: ["sec", "secs", "second", "seconds", "с", "сек", "секунда", "секунды", "секунд", "секундах"],
    dimension: TIME,
    factor: 1,
  },
  // `мин` doubles as the `min` function alias (registry/functions.ts); the two
  // never collide because the parser reads `10 мин` as a quantity and `мин(…)`
  // as a call — different syntactic contexts, different registries.
  { name: "min", aliases: ["mins", "minute", "minutes", "мин", "минута", "минуты", "минут", "минутах"], dimension: TIME, factor: 60 },
  {
    name: "h",
    aliases: ["hr", "hrs", "hour", "hours", "ч", "час", "часа", "часы", "часов", "часах"],
    dimension: TIME,
    factor: 3600,
  },

  // Volume — base: cubic meter (m³). US customary measures (see the header): a
  // gallon is 231 cubic inches and the cooking units chain down from the US
  // fluid ounce (cup = 8 fl oz, tbsp = ½ fl oz, tsp = ⅓ tbsp). Cooking units
  // (cup/tbsp/tsp) are English-only — their Russian forms are multi-word
  // ("столовая ложка") and can't be single-token aliases.
  {
    name: "l",
    aliases: [
      "liter", "liters", "litre", "litres",
      "л", "литр", "литра", "литры", "литров", "литрах",
    ],
    dimension: VOLUME,
    factor: 0.001,
  },
  {
    name: "ml",
    aliases: [
      "milliliter", "milliliters", "millilitre", "millilitres",
      "мл", "миллилитр", "миллилитра", "миллилитры", "миллилитров", "миллилитрах",
    ],
    dimension: VOLUME,
    factor: 0.000001,
  },
  {
    name: "gal",
    aliases: ["gallon", "gallons", "gals", "галлон", "галлона", "галлоны", "галлонов", "галлонах"],
    dimension: VOLUME,
    factor: 0.003785411784,
  },
  {
    name: "qt",
    aliases: ["quart", "quarts", "qts", "кварта", "кварты", "кварт", "квартах"],
    dimension: VOLUME,
    factor: 0.000946352946,
  },
  {
    name: "pt",
    aliases: ["pint", "pints", "pts", "пинта", "пинты", "пинт", "пинтах"],
    dimension: VOLUME,
    factor: 0.000473176473,
  },
  { name: "cup", aliases: ["cups"], dimension: VOLUME, factor: 0.0002365882365 },
  { name: "tbsp", aliases: ["tbs", "tablespoon", "tablespoons"], dimension: VOLUME, factor: 1.478676478125e-5 },
  { name: "tsp", aliases: ["teaspoon", "teaspoons", "tsps"], dimension: VOLUME, factor: 4.92892159375e-6 },
];

// Keyed by lowercased name/alias so resolution is case-insensitive (matching the
// currency registry); the canonical `def.name` is what renders, so display is
// unaffected (`2 КМ` → "2 km").
const BY_NAME = new Map<string, UnitDefinition>();
for (const def of DEFINITIONS) {
  BY_NAME.set(def.name.toLowerCase(), def);
  for (const alias of def.aliases) BY_NAME.set(alias.toLowerCase(), def);
}

/** Resolve a unit name or alias to its definition (case-insensitive). */
export function lookupUnit(name: string): UnitDefinition | undefined {
  return BY_NAME.get(name.toLowerCase());
}

/** Whether `name` is a registered unit — the question the parser asks. */
export function isUnit(name: string): boolean {
  return BY_NAME.has(name.toLowerCase());
}

// --- Cubic-prefixed length units -------------------------------------------
//
// A cubic prefix turns a length unit into a volume: `cbm` → cubic meter,
// `cucm` → cubic centimeter. This is the single place that rule lives — the
// parser asks `isUnitLike` (single joined token) / `isCubicPrefix` + `isLengthUnit`
// (spaced two-token form), and operations.ts builds the `{ length: 3 }` quantity
// from a `UnitPower`.

/** Cubic prefixes, longest-first so `cubic` strips before its own prefix `cu`. */
const CUBIC_PREFIXES = ["cubic", "cu", "cb"] as const;
const CUBIC_PREFIX_SET = new Set<string>(CUBIC_PREFIXES);

/** Whether a unit is a pure length — the only dimension a cubic prefix accepts. */
function isLength(def: UnitDefinition): boolean {
  const d = def.dimension;
  return d.length === 1 && !d.mass && !d.time;
}

/** Whether `name` is a bare cubic prefix word (`cubic` / `cu` / `cb`). */
export function isCubicPrefix(name: string): boolean {
  return CUBIC_PREFIX_SET.has(name.toLowerCase());
}

/** Whether `name` names a plain length unit — the base a cubic prefix cubes. */
export function isLengthUnit(name: string): boolean {
  const def = lookupUnit(name);
  return def !== undefined && isLength(def);
}

/**
 * A unit resolved to its base definition plus the power to raise it to: `1` for
 * an ordinary unit, `3` for a cubic-prefixed length unit written as one joined
 * token (`cbm` → cubic meter). Direct lookup wins first, so a real unit that
 * happens to start with a prefix (`cup`) is never mis-read as `cu` + `p`. The
 * spaced form (`cu cm`) is joined into a single name by the parser before it
 * reaches here.
 */
export interface UnitPower {
  def: UnitDefinition;
  /** 1 for a plain unit, 3 for a cubic-prefixed length unit. */
  exponent: number;
}

export function lookupUnitPower(name: string): UnitPower | undefined {
  const direct = lookupUnit(name);
  if (direct) return { def: direct, exponent: 1 };
  const lower = name.toLowerCase();
  for (const prefix of CUBIC_PREFIXES) {
    if (lower.length > prefix.length && lower.startsWith(prefix)) {
      const inner = lookupUnit(lower.slice(prefix.length));
      if (inner && isLength(inner)) return { def: inner, exponent: 3 };
    }
  }
  return undefined;
}

/** Whether `name` resolves as a unit or a cubic-prefixed length unit. */
export function isUnitLike(name: string): boolean {
  return lookupUnitPower(name) !== undefined;
}
