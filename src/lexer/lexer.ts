import { isCurrencySymbol } from "../registry/currencies.js";
import type { Token, TokenKind } from "./token.js";

const OPERATOR_CHARS = new Set(["+", "-", "*", "/", "^"]);

// `1k` / `10K` / `2.5m` magnitude abbreviations: a single letter directly
// suffixing a number multiplies it (Numi/Soulver convenience). The scaling is
// purely lexical — part of the number *literal*, the same category as the
// decimal point — so it lives here, not in a registry. Case-insensitive.
//
// Cyrillic `к`/`м`/`б` (×10³/⁶/⁹) are additive aliases of `k`/`m`/`b`. Two of
// them shadow unit abbreviations (`м` is also "metre", `км` is "km"), so the
// disambiguation is the *adjacency* rule the suffix already obeys: a suffix
// attaches only as a lone letter directly after the digits with no following
// identifier char. Thus `10м` is ten million while `10 м` (spaced) and `10мм`
// (two letters) are a metre quantity, mirroring English `10m` vs `10 m`. `к`/`б`
// name no unit, so `10 к` / `10 б` simply degrade to prose. The spelled-out
// thousand words live in MAGNITUDE_WORDS below (a lone letter can't spell them).
const MAGNITUDE_SUFFIX: Record<string, number> = {
  k: 1e3, // thousand
  m: 1e6, // million
  b: 1e9, // billion
  к: 1e3, // thousand (Cyrillic, alias of k)
  м: 1e6, // million (Cyrillic, alias of m)
  б: 1e9, // billion (Cyrillic, alias of b)
};

// Spelled-out magnitude words — the word-form of a magnitude suffix, e.g. the
// Russian slang `косарь` ("a grand", ×10³) and `лям` ("a mil", ×10⁶), plus the
// English slang `grand`/`band`/`rack`/`stack`/`bag` (all ×10³) and `bill`
// (a hundred-dollar bill, ×10²). Unlike the
// single-letter suffixes these can't attach in the scanner (a multi-letter word
// is indistinguishable from a unit at lex time, and `5 косарей` is normally
// written with a space), so they attach in the parser via the
// `<number> <magnitude-word>` rule — the same adjacency the parser already uses
// for `<number> <unit>`. The data lives here, next to MAGNITUDE_SUFFIX, because
// both express the one idea "this token scales the number literal". The words
// are unambiguous (no unit or keyword spells them), so they resolve whether or
// not a space precedes them. Both singular and plural/declined forms are listed
// so `1 rack` and `5 racks` (or `1 косарь` / `5 косарей`) both scale.
const MAGNITUDE_WORDS: Record<string, number> = {
  косарь: 1e3,
  косаря: 1e3,
  косарей: 1e3,
  лям: 1e6,
  ляма: 1e6,
  лямов: 1e6,
  grand: 1e3,
  grands: 1e3,
  band: 1e3,
  bands: 1e3,
  rack: 1e3,
  racks: 1e3,
  stack: 1e3,
  stacks: 1e3,
  bag: 1e3,
  bags: 1e3,
  bill: 1e2,
  bills: 1e2,
};

function magnitudeOf(ch: string): number | undefined {
  return MAGNITUDE_SUFFIX[ch.toLowerCase()];
}

/**
 * The multiplier of a spelled-out magnitude word (`косарь` → 1000), or
 * `undefined` if `name` isn't one. Case-insensitive, like every alias. The
 * parser consults this on the identifier trailing a number, exactly as it asks
 * `isUnit` — keeping the lexer dumb about which words are magnitudes.
 */
export function lookupMagnitudeWord(name: string): number | undefined {
  const mult = MAGNITUDE_WORDS[name.toLowerCase()];
  return mult;
}

/** Whether `name` is a spelled-out magnitude word — used by the highlighter. */
export function isMagnitudeWord(name: string): boolean {
  return lookupMagnitudeWord(name) !== undefined;
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

/**
 * Cyrillic letters, so identifiers (units, keywords, variable names, magnitude
 * words) can be written in Russian. Covers а–я / А–Я (contiguous UTF-16 ranges)
 * plus ё / Ё, which sit just outside those ranges. ASCII digits remain the only
 * digits — there are no Cyrillic digits to support.
 */
function isCyrillic(ch: string): boolean {
  return (ch >= "а" && ch <= "я") || (ch >= "А" && ch <= "Я") || ch === "ё" || ch === "Ё";
}

function isIdentifierStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || isCyrillic(ch);
}

function isIdentifierPart(ch: string): boolean {
  return isIdentifierStart(ch) || isDigit(ch);
}

/**
 * Scans a single line into tokens. Whitespace is skipped (never emitted) and
 * the stream always ends with an `eof` token so the parser has a clear stop.
 *
 * Never throws: an unrecognised character becomes an `unknown` token, leaving
 * the *parser* to decide what to do (it degrades the whole line to plain text).
 * That separation keeps "is this a calculation?" out of the lexer.
 */
export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  const push = (kind: TokenKind, start: number, end: number) => {
    tokens.push({ kind, text: line.slice(start, end), start, end });
  };

  while (i < line.length) {
    const ch = line[i];

    // Whitespace: skip.
    if (ch === " " || ch === "\t") {
      i += 1;
      continue;
    }

    // Number: digits with at most one decimal point, plus an optional `k`/`m`/`b`
    // magnitude suffix (Thousands separators and exponents are later phases.)
    if (isDigit(ch) || (ch === "." && isDigit(line[i + 1] ?? ""))) {
      const start = i;
      let seenDot = false;
      while (i < line.length) {
        const c = line[i];
        if (isDigit(c)) {
          i += 1;
        } else if (c === "." && !seenDot && isDigit(line[i + 1] ?? "")) {
          seenDot = true;
          i += 1;
        } else {
          break;
        }
      }
      // A magnitude suffix counts only when it's a lone letter — i.e. NOT
      // followed by another identifier char. That guard keeps `10km` as
      // `10` + `km` (a quantity) and `5kg` as `5` + `kg`, while `10k`, `10k + 2`,
      // and `$10k` pick up the multiplier. The same guard disambiguates the
      // Cyrillic suffixes from unit abbreviations: `10м` is ten million but
      // `10мм`/`10км`/`10мин` keep their unit (a second letter follows). The
      // suffix's value is applied in `parseNumberLiteral`; the token keeps the
      // full source slice so it highlights as one number.
      if (i < line.length && magnitudeOf(line[i]) !== undefined && !isIdentifierPart(line[i + 1] ?? "")) {
        i += 1;
      }
      push("number", start, i);
      continue;
    }

    // Identifier: a name. A variable today; possibly a unit / function later.
    if (isIdentifierStart(ch)) {
      const start = i;
      while (i < line.length && isIdentifierPart(line[i])) i += 1;
      push("identifier", start, i);
      continue;
    }

    // Comment: `#` runs to end of line. Like whitespace-skipping and the
    // magnitude suffix, this is lexical *structure*, not meaning — parse/eval
    // ignore the token; only the highlighter consumes it. Nothing after `#`
    // matters, so the scan ends here (the trailing `eof` is pushed below).
    if (ch === "#") {
      push("comment", i, line.length);
      break;
    }

    // Single-character tokens.
    if (OPERATOR_CHARS.has(ch)) {
      push("operator", i, i + 1);
    } else if (ch === "(") {
      push("lparen", i, i + 1);
    } else if (ch === ")") {
      push("rparen", i, i + 1);
    } else if (ch === ",") {
      push("comma", i, i + 1);
    } else if (ch === "=") {
      push("equals", i, i + 1);
    } else if (ch === "%") {
      push("percent", i, i + 1);
    } else if (isCurrencySymbol(ch)) {
      // A currency glyph ($ € £). The lexer only classifies it; which currency
      // it denotes is the registry's job (keeping the lexer dumb — same pattern
      // as `%`). The recognised set is the currency registry's symbols.
      push("currency", i, i + 1);
    } else {
      // Anything else: preserve as unknown and move on.
      push("unknown", i, i + 1);
    }
    i += 1;
  }

  push("eof", line.length, line.length);
  return tokens;
}

/**
 * Resolves a `number` token's source text to its numeric value, applying a
 * trailing `k`/`m`/`b` magnitude suffix (×10³ / ×10⁶ / ×10⁹) when present —
 * `"10k"` → `10000`, `"2.5m"` → `2500000`. The inverse of the scan rule above:
 * the scanner only ever attaches a suffix it recognised, so inspecting the
 * final character is sufficient (a plain literal's last char is a digit).
 */
export function parseNumberLiteral(text: string): number {
  const last = text[text.length - 1] ?? "";
  const magnitude = magnitudeOf(last);
  if (magnitude === undefined) return Number.parseFloat(text);
  return Number.parseFloat(text.slice(0, -1)) * magnitude;
}
