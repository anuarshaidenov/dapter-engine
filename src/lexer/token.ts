/**
 * The lexer's alphabet. Kinds are deliberately coarse and *syntactic* — the
 * lexer never decides whether `km` is a unit or `pi` a constant; those are all
 * `identifier`s, resolved later against a registry. Keeping the lexer dumb is
 * exactly what lets units / currencies / functions be added without touching it
 * (see DESIGN.md → "The three stable seams").
 */
export type TokenKind =
  | "number"
  | "identifier"
  | "operator" // + - * / ^  — the exact glyph is in `text`
  | "lparen"
  | "rparen"
  | "comma" // ',' — argument separator in function calls
  | "equals" // assignment '='
  | "percent" // '%' — a postfix; meaning is decided by the parser
  | "currency" // a currency glyph ($ € £); *which* currency is resolved downstream
  | "comment" // '#' to end of line; ignored by parse/eval, kept for highlighting
  | "eof" // synthetic end-of-line sentinel so the parser has a clear stop
  | "unknown"; // a char we don't recognise — preserved, never throws

// There is deliberately no `keyword` kind: reserved words (`in` / `to` / `as` /
// `of`) stay `identifier`s and are resolved downstream by text (registry/
// keywords.ts), keeping the lexer dumb (see DESIGN → "three stable seams").

export interface Token {
  kind: TokenKind;
  /** Exact source slice this token covers. */
  text: string;
  /** Offset of the first char within its line (line-relative). */
  start: number;
  /** Offset one past the last char (exclusive). */
  end: number;
}
