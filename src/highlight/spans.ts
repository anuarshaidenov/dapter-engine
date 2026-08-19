import { isAggregateWord } from "../registry/aggregates.js";
import { isCurrency } from "../registry/currencies.js";
import { isDurationUnit, isRelativeDateWord } from "../registry/dates.js";
import { acceptsBareCall } from "../registry/functions.js";
import { isKeyword, isWordOperator } from "../registry/keywords.js";
import { isCubicPrefix, isUnitLike } from "../registry/units.js";
import { isMagnitudeWord } from "../lexer/lexer.js";
import type { Token, TokenKind } from "../lexer/token.js";
import type { HighlightRole, HighlightSpan } from "../types.js";

// Roles that follow directly from the (syntactic) token kind. Tokens with no
// entry (parens, comma, eof, unknown) render as plain text. Identifiers are
// special-cased below because their role is *semantic*, not syntactic. A
// currency glyph is a "unit of money", so it reuses the `unit` role.
const ROLE_BY_KIND: Partial<Record<TokenKind, HighlightRole>> = {
  number: "number",
  operator: "operator",
  equals: "operator",
  percent: "operator",
  currency: "unit",
  comment: "comment",
};

/**
 * Whether a name resolves in the scope above the current line — env variable,
 * constant, or relative-date word. Backed by the evaluator's `resolveIdentifier`
 * so the highlighter and the evaluator agree exactly on what is "defined". See
 * `document.ts`, which threads the env-above each line into this predicate.
 */
export type IsDefined = (name: string) => boolean;

/**
 * Maps a line's tokens to flat highlight spans for the renderer (Phase 5: inline
 * coloring). Roles for units/currencies/keywords are resolved by **text** — the
 * lexer kept `km` and `in` as plain identifiers (DESIGN → "three stable seams"),
 * so this layer consults the registries to upgrade them.
 *
 * Two semantic upgrades make it scope-aware:
 *  - An identifier directly before `(` is a `function` name; one directly before
 *    `=` is an assignment target (a *definition* site), always `variable`.
 *  - Any other plain identifier is a **reference**: `variable` if `isDefined`
 *    says it resolves in scope, else `error` (an undefined reference). This is
 *    what makes `x = y + 1` colour `y` red exactly when the engine would flag it.
 *
 * Prose-awareness lives one level up in `document.ts`: a line whose value is
 * `null` (blank, plain text, or a lone unknown word like "lorem") emits **no**
 * spans, so prose renders as ordinary text rather than as miscoloured code — the
 * one exception being a full-line comment, which keeps its `comment` span.
 */
export function highlightSpans(tokens: Token[], isDefined: IsDefined): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const role = roleFor(tokens[i], tokens[i + 1], isDefined);
    if (!role) continue;
    // `line` is a placeholder here (0): a span's absolute line is stamped from its
    // owning line's array position when the flat `NotebookResult.tokens` projection
    // is built (see `assembleResult`). Keeping it off the span keeps a `LineResult`
    // position-independent, so the incremental session can reuse it at a shifted
    // index after an insert/delete.
    spans.push({ line: 0, start: tokens[i].start, end: tokens[i].end, role });
  }
  return spans;
}

function roleFor(token: Token, next: Token | undefined, isDefined: IsDefined): HighlightRole | undefined {
  if (token.kind === "identifier") {
    // A function-call name is identified the same way the parser does it — an
    // identifier directly before `(` — not by registry membership. This is what
    // lets `min(…)` (the function) and `10 min` (the minute unit) share a name
    // yet highlight differently.
    if (next?.kind === "lparen") return "function";
    // An identifier directly before `=` is the assignment target: a definition,
    // not a reference, so it's a `variable` even before it resolves to anything.
    if (next?.kind === "equals") return "variable";
    // No-paren call sugar (`sqrt 16`): a function name accepting one argument,
    // directly before a numeric operand, is a call here too — so it colours as a
    // `function`, not as an undefined reference (`sqrt`) or a unit (`min 5` vs
    // the `min` minute unit). Mirrors the parser's gate exactly (`acceptsBareCall`
    // + a number/currency follower) so colours never disagree with parsing.
    if (acceptsBareCall(token.text) && (next?.kind === "number" || next?.kind === "currency")) return "function";
    // Currency codes (`usd`) join glyphs under `unit`; a spelled-out magnitude
    // word (`косарей`) scales the number it follows, so it reads as a unit too.
    // `isUnitLike` also covers a cubic-joined unit (`cbm`); `isCubicPrefix` colours
    // the standalone prefix word in the spaced form (`cu` / `cubic` in `cu cm`).
    if (
      isUnitLike(token.text) ||
      isCubicPrefix(token.text) ||
      isCurrency(token.text) ||
      isDurationUnit(token.text) ||
      isMagnitudeWord(token.text)
    )
      return "unit";
    // Conversion keywords (`in`/`to`/`as`/`of`), relative-date literals
    // (`today`/`tomorrow`/…), and aggregate words (`sum`/`total`/`average`/`avg`/
    // `prev`/`previous`) all read as language keywords, so they share the role.
    // Like the relative-date precedent this wins over the reference check below,
    // so a resolving aggregate colours as a keyword, not a `variable`.
    if (isKeyword(token.text) || isRelativeDateWord(token.text) || isAggregateWord(token.text)) return "keyword";
    // Spelled-out operators ("times"/"plus"/…) colour like their punctuation
    // form, not as a reference — they *are* operators, just written as words.
    if (isWordOperator(token.text)) return "operator";
    // A plain reference: resolved → variable, undefined → error.
    return isDefined(token.text) ? "variable" : "error";
  }
  return ROLE_BY_KIND[token.kind];
}

/**
 * The theme-token **keys** `roleColor` can return — deliberately a set of names,
 * not colour values. The engine never knows what `syntaxNumber` looks like; the
 * host resolves the key against its own live light/dark theme at render time.
 * That is what keeps highlighting pure and testable in plain Node.
 *
 * A host with its own token names maps these across in one lookup; a host with
 * no theme system can treat them as nine CSS custom properties.
 */
export type ThemeColor =
  | "syntaxNumber"
  | "syntaxVariable"
  | "syntaxFunction"
  | "syntaxUnit"
  | "syntaxKeyword"
  | "syntaxOperator"
  | "syntaxComment"
  | "syntaxError"
  | "text";

/**
 * The role → theme-token mapping, kept here (the documented home, DESIGN →
 * "Syntax highlighting") as a pure lookup that returns a `ThemeColor` **key** —
 * never a colour value. The renderer resolves the key against the live
 * light/dark theme at render time, so this stays framework-free and unit
 * testable in Node while the actual colours follow the user's colour scheme.
 *
 * Each role maps to a dedicated `syntax*` token the host defines. däpter tunes
 * that palette per scheme — deep jewel tones on the cream canvas, lifted hues on
 * the off-black one: numbers teal, variables azure, functions violet, units
 * emerald, keywords amber, operators and comments quiet warm grays, errors red.
 * `plain` text alone maps to the primary `text` token so untouched prose matches
 * the surrounding paragraph exactly.
 */
const ROLE_COLOR: Record<HighlightRole, ThemeColor> = {
  number: "syntaxNumber",
  variable: "syntaxVariable",
  function: "syntaxFunction",
  unit: "syntaxUnit",
  keyword: "syntaxKeyword",
  operator: "syntaxOperator",
  comment: "syntaxComment",
  error: "syntaxError",
  plain: "text",
};

export function roleColor(role: HighlightRole): ThemeColor {
  return ROLE_COLOR[role];
}
