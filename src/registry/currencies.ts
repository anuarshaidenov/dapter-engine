/**
 * The currency registry — the extensibility seam for money, the sibling of
 * registry/units.ts. Adding a currency is a **data entry** here (DESIGN → "three
 * stable seams"): a canonical `code`, a display `symbol`, and the spellings that
 * resolve to it. The lexer stays dumb — it emits a `currency` token for any glyph
 * in `CURRENCY_SYMBOLS` and an `identifier` for codes like `usd`; this registry
 * is what gives those tokens meaning, exactly as units do for `km`.
 *
 * Exchange rates are *not* baked in here. They are **injected as data** through
 * `evaluateDocument(text, rates)` so the engine stays pure and deterministic (no
 * `Date.now()`, no network). The static `DEFAULT_RATES` below only makes the
 * engine work out of the box; tests inject their own table for reproducibility.
 *
 * One currency per glyph: a currency gets a single-char `symbol` only when the
 * glyph is unique and unused (`$`/`€`/`£`/`¥`/`₸`/`₽`/`₹`/`₩`/`₺`/`฿`). Currencies
 * whose glyph would collide (CNY also uses `¥`; CAD/AUD/etc. use `$`) instead set
 * `symbol` to their ISO code and are written and looked up by code (`100 cny`,
 * `50 cad`); formatMoney renders those with the code (`CNY 100.00`). Only the
 * single-char glyphs feed `CURRENCY_SYMBOLS`, the lexer's prefix-literal path.
 *
 * `pound`/`pounds` — and their Russian forms `фунт`/`фунтов` — are deliberately
 * NOT GBP aliases: they already name the mass unit `lb` (registry/units.ts), and
 * the parser resolves a suffix as a unit before a currency, so `5 pounds` /
 * `5 фунтов` stays a weight. GBP is written `£5` or `5 gbp`. This mirrors the
 * `inch`-vs-`in` collision rule from Phase 2.
 *
 * Aliases are language-agnostic data: each currency also carries its Russian
 * spellings (with the common declensions), lexed as ordinary Cyrillic
 * identifiers (see lexer `isCyrillic`) and resolved case-insensitively —
 * `5000 тенге`, `100 рублей`, `20 лир`, `$` slang `баксы`. Rates never enter
 * here: an alias only resolves to a `code`, and the injected table is keyed by
 * that code, so a spelling and its exchange rate are fully decoupled. Kazakh
 * spelling (`теңге`) is out of scope — the lexer's identifier range is Russian
 * а–я only, so Kazakh-specific letters (ң, ә, …) don't lex.
 */
export interface CurrencyDefinition {
  /** Canonical ISO-style code, uppercase, e.g. "USD". Stored on `money` values. */
  code: string;
  /**
   * Display token: a unique single-char glyph for prefix literals and formatting
   * (`$50`, `$1,250.00`), or the ISO code when the currency has no unique glyph
   * (`CNY`, formatted `CNY 100.00`). Only single-char glyphs become lexer symbols.
   */
  symbol: string;
  /** Spellings (lowercased) that also resolve to this currency. */
  aliases: string[];
}

// Russian spellings are listed alongside the English ones (case-insensitive,
// with the common declensions — including the prepositional plural `долларах` /
// `рублях` / `иенах`, the form that follows the conversion keyword `в`, so
// "200 долларов в евро" and "сколько это в рублях" both resolve), mirroring the
// Cyrillic aliases units already carry. Indeclinable names (`евро`, `тенге`,
// `песо`) need no extra form. GBP gets none — `фунт` names the mass unit `lb`
// (see header note). SEK
// alone takes `крона`/`крон` (it already owns the English `krona`); the other
// krone/krona currencies aren't in the set, so the word is unambiguous here.
const DEFINITIONS: CurrencyDefinition[] = [
  // Glyph currencies — a unique single-char symbol enables prefix literals
  // (`$50`, `₸5000`).
  { code: "USD", symbol: "$", aliases: ["usd", "dollar", "dollars", "доллар", "доллара", "доллары", "долларов", "долларах", "бакс", "бакса", "баксы", "баксов", "баксах"] },
  { code: "EUR", symbol: "€", aliases: ["eur", "euro", "euros", "евро"] },
  { code: "GBP", symbol: "£", aliases: ["gbp"] },
  { code: "JPY", symbol: "¥", aliases: ["jpy", "yen", "иена", "иены", "иен", "иенах", "йена", "йены", "йен", "йенах"] },
  { code: "KZT", symbol: "₸", aliases: ["kzt", "tenge", "тенге", "тг", "кзт"] },
  { code: "RUB", symbol: "₽", aliases: ["rub", "ruble", "rubles", "rouble", "рубль", "рубля", "рубли", "рублей", "рублях", "руб"] },
  { code: "INR", symbol: "₹", aliases: ["inr", "rupee", "rupees", "рупия", "рупии", "рупий", "рупиях"] },
  { code: "KRW", symbol: "₩", aliases: ["krw", "won", "вона", "воны", "вон", "вонах"] },
  { code: "TRY", symbol: "₺", aliases: ["try", "lira", "лира", "лиры", "лир", "лире", "лиру", "лирой", "лирами", "лирах"] },
  { code: "THB", symbol: "฿", aliases: ["thb", "baht", "бат", "бата", "баты", "батов", "батах"] },
  // Code-only currencies — no unique glyph (or it collides with `$`/`¥`), so
  // they're written by code (`100 cny`, `50 chf`) and formatted with the code.
  { code: "CNY", symbol: "CNY", aliases: ["cny", "yuan", "rmb", "renminbi", "юань", "юаня", "юани", "юаней", "юанях"] },
  { code: "CHF", symbol: "CHF", aliases: ["chf", "franc", "francs", "франк", "франка", "франки", "франков", "франках"] },
  { code: "CAD", symbol: "CAD", aliases: ["cad"] },
  { code: "AUD", symbol: "AUD", aliases: ["aud"] },
  { code: "AED", symbol: "AED", aliases: ["aed", "dirham", "дирхам", "дирхама", "дирхамы", "дирхамов", "дирхамах"] },
  { code: "BRL", symbol: "BRL", aliases: ["brl", "real", "reais", "реал", "реала", "реалы", "реалов", "реалах"] },
  { code: "MXN", symbol: "MXN", aliases: ["mxn", "песо"] },
  { code: "SGD", symbol: "SGD", aliases: ["sgd"] },
  { code: "HKD", symbol: "HKD", aliases: ["hkd"] },
  { code: "NOK", symbol: "NOK", aliases: ["nok"] },
  { code: "SEK", symbol: "SEK", aliases: ["sek", "krona", "kronor", "крона", "кроны", "крон", "кронах"] },
  { code: "PLN", symbol: "PLN", aliases: ["pln", "zloty", "злотый", "злотые", "злотых"] },
  { code: "ZAR", symbol: "ZAR", aliases: ["zar", "rand", "ранд", "ранда", "ранды", "рандов", "рандах"] },
];

// Keyed by exact symbol and by lowercased code/alias, so lookup is
// case-insensitive for words ("USD", "usd", "Dollars") while symbols stay exact.
const BY_KEY = new Map<string, CurrencyDefinition>();
for (const def of DEFINITIONS) {
  BY_KEY.set(def.symbol, def);
  BY_KEY.set(def.code.toLowerCase(), def);
  for (const alias of def.aliases) BY_KEY.set(alias.toLowerCase(), def);
}

// The set of glyphs the lexer recognises as `currency` tokens (data-driven).
// Only single-character glyphs qualify: code-only currencies set `symbol` to
// their multi-char ISO code (`CNY`), which is reached by the identifier path,
// not as a prefix glyph.
export const CURRENCY_SYMBOLS = new Set(
  DEFINITIONS.map((d) => d.symbol).filter((s) => Array.from(s).length === 1),
);

/** Whether a single character is a currency glyph — asked by the dumb lexer. */
export function isCurrencySymbol(ch: string): boolean {
  return CURRENCY_SYMBOLS.has(ch);
}

/** Resolve a symbol, code, or alias to its definition. */
export function lookupCurrency(text: string): CurrencyDefinition | undefined {
  return BY_KEY.get(text) ?? BY_KEY.get(text.toLowerCase());
}

/** Whether `text` names a currency — the question the parser asks of a suffix. */
export function isCurrency(text: string): boolean {
  return lookupCurrency(text) !== undefined;
}

/**
 * An injected exchange-rate table. Each entry is the number of units of that
 * currency per **one unit of a common reference** (the default table uses USD as
 * the reference, so `USD: 1`). Converting A→B is therefore `amount * rates[B] /
 * rates[A]`, which is independent of which currency the reference happens to be.
 * `{ USD: 1, EUR: 2 }` reads as "1 USD = 2 EUR".
 */
export type ExchangeRates = Record<string, number>;

/**
 * A small, static, deterministic default so the engine works with no injected
 * rates. These are illustrative, not live — production/UI callers that care
 * about real rates inject their own table (the whole point of keeping rates as
 * injected data). Roughly mid-2020s levels, USD-referenced.
 */
export const DEFAULT_RATES: ExchangeRates = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
};

/**
 * Convert `amount` from one currency to another via an injected rate table.
 * Returns `undefined` when either side has no rate (the caller turns that into a
 * user-facing error). Same-currency conversion is the identity.
 */
export function convertCurrency(
  amount: number,
  from: string,
  to: string,
  rates: ExchangeRates,
): number | undefined {
  if (from === to) return amount;
  const fromRate = rates[from];
  const toRate = rates[to];
  if (fromRate === undefined || toRate === undefined) return undefined;
  return amount * (toRate / fromRate);
}
