/**
 * Reserved words the parser treats specially. They stay plain `identifier`
 * tokens in the lexer (it never learns what they mean — DESIGN → "three stable
 * seams"); the parser and highlighter consult these sets by text, case-insensitively.
 *
 * - `in` / `to` / `as` (Russian `в` / `на`) introduce a unit `conversion`
 *   ("100 km in mi", "100 км в ми"). They bind *below* `+ -`, so
 *   "10 km + 5 m in mi" reads as "(10 km + 5 m) in mi".
 * - `of` (Russian `от`) applies a percentage ("20% of 300", "20% от 300").
 *
 * `в` / `на` / `от` are ordinary Russian words, but — exactly like English
 * `in`/`to`/`of` — they only steer parsing inside their guarded context (the
 * left side must already be a convertible value or a percent), so prose like
 * "позвонить в банк" or "письмо от друга" still degrades to plain text.
 *
 * Because `in` is reserved here, the inch unit is written `inch`/`inches`
 * (registry/units.ts), avoiding an ambiguous double meaning for `in`.
 */
export const CONVERSION_KEYWORDS = new Set(["in", "to", "as", "в", "на"]);

/** Percent application: English `of`, Russian `от`. */
export const PERCENT_OF_KEYWORDS = new Set(["of", "от"]);

/**
 * Spelled-out arithmetic operators — the word form of `+ - * /` ("8 times 9",
 * "3 plus 4", "10 over 2"). Like every reserved word they stay plain `identifier`
 * tokens in the lexer; the parser maps the word to its operator symbol and then
 * treats it *identically* to the punctuation form — same precedence, same
 * associativity, same `operations.ts` semantics — so nothing downstream learns a
 * new operator. There is deliberately no word for `^`.
 *
 * Like a conversion keyword these only steer parsing when a real expression sits
 * on each side: the Pratt loop parses a right operand and, finding none (prose
 * like "rang 8 times"), throws and degrades the whole line to text. So a lone
 * "times"/"over" in prose never turns a sentence into a calculation.
 *
 * (Multi-word forms — "divided by", "multiplied by" — and Russian operators,
 * which are naturally two words ("умножить на"), are deferred; these are the
 * unambiguous single-word cases.)
 */
const WORD_OPERATORS: Record<string, string> = {
  plus: "+",
  minus: "-",
  times: "*",
  over: "/",
  divided: "/",
  divide: "/",
};

/** The operator symbol a word names (`"times"` → `"*"`), or `undefined`. */
export function wordOperator(text: string): string | undefined {
  return WORD_OPERATORS[text.toLowerCase()];
}

/** Whether `text` is a spelled-out arithmetic operator — used by the highlighter. */
export function isWordOperator(text: string): boolean {
  return wordOperator(text) !== undefined;
}

export function isConversionKeyword(text: string): boolean {
  return CONVERSION_KEYWORDS.has(text.toLowerCase());
}

export function isPercentOfKeyword(text: string): boolean {
  return PERCENT_OF_KEYWORDS.has(text.toLowerCase());
}

/** Whether `text` is any reserved keyword — used by the highlighter. */
export function isKeyword(text: string): boolean {
  return isConversionKeyword(text) || isPercentOfKeyword(text);
}
