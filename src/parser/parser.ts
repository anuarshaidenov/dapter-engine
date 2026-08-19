import { isCurrency } from "../registry/currencies.js";
import { isDurationUnit } from "../registry/dates.js";
import { acceptsBareCall } from "../registry/functions.js";
import { isConversionKeyword, isPercentOfKeyword, wordOperator } from "../registry/keywords.js";
import { isCubicPrefix, isLengthUnit, isUnitLike } from "../registry/units.js";
import { lookupMagnitudeWord, parseNumberLiteral } from "../lexer/lexer.js";
import type { Token, TokenKind } from "../lexer/token.js";
import type { Expression, Span, Statement } from "./ast.js";

/** Thrown internally when a line can't be parsed; caught and turned into text. */
class ParseError extends Error {}

/**
 * Asks whether a bare identifier names a value that can be converted — i.e. a
 * variable holding a quantity or money defined *above* the current line. It's the
 * scope-aware half of the `in`/`to`/`as` gate: `document.ts` supplies a predicate
 * backed by the env-so-far, so `num = 200 usd` then `num in eur` converts, while
 * an undefined name (prose like "switch to min") returns false and degrades to
 * text. Defaults to "never" so callers without an env (e.g. the parser tests)
 * keep the literal-only behaviour.
 */
export type ConvertibleVarPredicate = (name: string) => boolean;

// Unary `-`/`+` bind tighter than `* /` but looser than `^`, so `-3^2` is
// `-(3^2)` and `-a * b` is `(-a) * b` — the common mathematical convention.
const PREFIX_BP = 25;

// Conversion keywords (`in`/`to`/`as`) bind looser than `+ -` so a whole sum is
// converted as a unit: "10 km + 5 m in mi" === "(10 km + 5 m) in mi". `of` binds
// like multiplication so "20% of 300" reads as "(20% of 300)".
const CONVERSION_BP = 5;
const OF_BP = 20;

// Left binding power per infix operator. `recurseBp` encodes associativity:
// equal to `lbp` for left-associative operators, one less for right-associative
// (`^`), so equal-precedence chains nest the correct way.
const INFIX: Record<string, { lbp: number; recurseBp: number }> = {
  "+": { lbp: 10, recurseBp: 10 },
  "-": { lbp: 10, recurseBp: 10 },
  "*": { lbp: 20, recurseBp: 20 },
  "/": { lbp: 20, recurseBp: 20 },
  "^": { lbp: 30, recurseBp: 29 },
};

/**
 * A Pratt (precedence-climbing) parser over one line's tokens. Pratt is chosen
 * deliberately: adding an operator — or the conversion / percent keywords units
 * need (`in`, `to`, `as`, `of`) — is a one-line table entry, never a structural
 * rewrite. See DESIGN → "Parsing strategy".
 */
class Parser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly isConvertibleVar: ConvertibleVarPredicate = () => false,
  ) {}

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private advance(): Token {
    return this.tokens[this.pos++];
  }

  private expect(kind: TokenKind): Token {
    if (this.peek().kind !== kind) throw new ParseError();
    return this.advance();
  }

  /**
   * Whether the upcoming token begins a numeric operand — the gate, alongside
   * `acceptsBareCall`, for the no-paren call sugar (`sqrt 16`). Only a number or
   * a currency glyph qualifies; a bare identifier deliberately does not, so a
   * function name followed by a word ("round trip") stays prose. A `(` directly
   * after the name is already handled by the ordinary paren-call path above.
   */
  private startsBareCallArgument(): boolean {
    const kind = this.peek().kind;
    return kind === "number" || kind === "currency";
  }

  /**
   * Reads a conversion target starting at `pos`: a single unit / currency /
   * duration-unit token (incl. a cubic-joined unit like `cbm`), or the two-token
   * spaced cubic form (`cu cm`, `cubic inches`). Returns the canonical target
   * text (the prefix joined to the unit, so `applyConversion` resolves it the
   * same way it resolves a `<number> <unit>`), how many tokens to consume, and
   * the end offset — or `undefined` when the tokens aren't a target, leaving the
   * conversion keyword unconsumed so the line degrades to prose.
   */
  private readUnitTarget(pos: number): { text: string; count: number; end: number } | undefined {
    const t1 = this.tokens[pos];
    if (!t1 || t1.kind !== "identifier") return undefined;
    if (isUnitLike(t1.text) || isCurrency(t1.text) || isDurationUnit(t1.text)) {
      return { text: t1.text, count: 1, end: t1.end };
    }
    if (isCubicPrefix(t1.text)) {
      const t2 = this.tokens[pos + 1];
      if (t2?.kind === "identifier" && isLengthUnit(t2.text)) {
        return { text: `${t1.text}${t2.text}`, count: 2, end: t2.end };
      }
    }
    return undefined;
  }

  private atEnd(): boolean {
    const kind = this.peek().kind;
    // A trailing `#` comment ends the parseable part of the line, so it's a stop
    // just like `eof`: `2 + 2 # rent` parses as `2 + 2`, the comment ignored here
    // (kept only as a token for highlighting). A line that *starts* with a
    // comment is caught in parseStatement before this is reached.
    return kind === "eof" || kind === "comment";
  }

  parseStatement(): Statement {
    // A full-line comment (`# groceries`) is its own statement — no value, but
    // its token still highlights as a comment. Handled before `atEnd()` (which
    // also treats a comment as a stop) so it isn't mistaken for a blank line.
    const first = this.peek();
    if (first.kind === "comment") {
      this.advance();
      return { type: "comment", text: first.text, span: spanOf(first) };
    }

    if (this.atEnd()) return { type: "empty" };

    // Assignment: `<identifier> = <expression>`.
    if (this.peek().kind === "identifier" && this.tokens[this.pos + 1]?.kind === "equals") {
      const name = this.advance(); // identifier
      this.advance(); // '='
      const expr = this.parseExpression(0);
      if (!this.atEnd()) throw new ParseError(); // trailing junk → not a clean assignment
      return {
        type: "assignment",
        name: name.text,
        expr,
        span: { start: name.start, end: expr.span.end },
      };
    }

    const expr = this.parseExpression(0);
    if (!this.atEnd()) throw new ParseError();
    return { type: "expression", expr };
  }

  /**
   * Parses a bare expression that must consume the whole remaining line. The label
   * path reuses this on a trailing run of tokens; unlike `parseStatement` it handles
   * no assignment/comment prefix (a label's tail is always a plain expression) and
   * throws — caught by the caller — when the tokens don't form one.
   */
  parseBareExpression(): Expression {
    const expr = this.parseExpression(0);
    if (!this.atEnd()) throw new ParseError();
    return expr;
  }

  parseExpression(minBp: number): Expression {
    let left = this.parsePrefix();

    for (;;) {
      const t = this.peek();

      // Postfix `%`: binds tighter than any binary operator, so `50 + 20%` is
      // `50 + (20%)`.
      if (t.kind === "percent") {
        this.advance();
        left = { type: "percent", value: left, span: { start: left.span.start, end: t.end } };
        continue;
      }

      // Conversion keyword (`in`/`to`/`as`). Two guards keep prose like
      // "note to self" / "talk to bob" from being read as a calculation: the
      // left side must already be a convertible value (a quantity or money), and
      // the target must be a registered unit, currency, or duration unit (`readUnitTarget`,
      // which also reads the two-token cubic form `in cu cm`). Either failing
      // leaves the keyword unconsumed, so the line degrades to text.
      if (t.kind === "identifier" && isConversionKeyword(t.text)) {
        if (CONVERSION_BP <= minBp) break;
        if (!containsConvertible(left, this.isConvertibleVar)) break;
        const target = this.readUnitTarget(this.pos + 1);
        if (!target) break;
        this.advance(); // keyword
        for (let k = 0; k < target.count; k++) this.advance(); // target unit / currency (1–2 tokens)
        left = { type: "conversion", expr: left, target: target.text, span: { start: left.span.start, end: target.end } };
        continue;
      }

      // `of` applies a percentage ("20% of 300"). Guarded on the left being a
      // percent so "out of office" stays prose.
      if (t.kind === "identifier" && isPercentOfKeyword(t.text)) {
        if (OF_BP <= minBp) break;
        if (!containsPercent(left)) break;
        this.advance();
        const right = this.parseExpression(OF_BP);
        left = { type: "binary", op: "of", left, right, span: { start: left.span.start, end: right.span.end } };
        continue;
      }

      // Ordinary infix operators.
      if (t.kind === "operator") {
        const rule = INFIX[t.text];
        if (!rule || rule.lbp <= minBp) break;
        this.advance();
        const right = this.parseExpression(rule.recurseBp);
        left = {
          type: "binary",
          op: t.text,
          left,
          right,
          span: { start: left.span.start, end: right.span.end },
        };
        continue;
      }

      // Spelled-out operators ("8 times 9", "3 plus 4"). They lex as identifiers
      // (the lexer stays dumb); here the word maps to its symbol and is handled
      // exactly like the punctuation form above — same precedence/associativity
      // from INFIX. With no valid right operand (prose "rang 8 times") the
      // recursive call throws and the line degrades to text.
      if (t.kind === "identifier") {
        const op = wordOperator(t.text);
        if (op) {
          const rule = INFIX[op];
          if (rule.lbp <= minBp) break;
          this.advance();
          const right = this.parseExpression(rule.recurseBp);
          left = {
            type: "binary",
            op,
            left,
            right,
            span: { start: left.span.start, end: right.span.end },
          };
          continue;
        }
      }

      break;
    }

    return left;
  }

  private parsePrefix(): Expression {
    const t = this.peek();
    switch (t.kind) {
      case "number": {
        this.advance();
        let value = parseNumberLiteral(t.text);
        let end = t.end;
        // `<number> <magnitude-word>` → a scaled number literal (`5 косарей` =
        // 5000), the word-form of the lexer's `к`/`м`/`б` suffix. It folds into
        // the literal (no new node/value kind), so the word is part of the
        // number for evaluation; the highlighter colours its token as a `unit`.
        // Checked before unit/currency/duration — magnitude words name none of
        // those, so the order is only a matter of trying the cheapest gate first.
        const after = this.peek();
        if (after.kind === "identifier" && lookupMagnitudeWord(after.text) !== undefined) {
          this.advance();
          value *= lookupMagnitudeWord(after.text)!;
          end = after.end;
        }
        const number: Expression = {
          type: "numberLiteral",
          value,
          raw: t.text,
          span: { start: t.start, end },
        };
        // `<number> <unit>` → quantity and `<number> <currency-code>` → money,
        // asking the registries whether the trailing identifier is a unit or a
        // currency. The lexer stays dumb; this adjacency rule lives here.
        // Reserved keywords (`in`/`to`/`as`/`of`) are neither, so they're never
        // swallowed. Units and currencies are disjoint, so order doesn't matter.
        const next = this.peek();
        if (next.kind === "identifier" && isUnitLike(next.text)) {
          this.advance();
          return { type: "quantity", value: number, unit: next.text, span: { start: t.start, end: next.end } };
        }
        // `<number> <cubic-prefix> <length-unit>` → a volume, the spaced form of
        // the cubic prefix (`20 cu cm`, `30 cubic inches`). Prefix + unit are
        // joined into one canonical name (`cucm`, `cubicinches`) that makeQuantity
        // resolves via the same `lookupUnitPower` the joined single token (`cbm`)
        // uses. The joined single-token form is already handled by `isUnitLike` above.
        if (next.kind === "identifier" && isCubicPrefix(next.text)) {
          const inner = this.tokens[this.pos + 1];
          if (inner?.kind === "identifier" && isLengthUnit(inner.text)) {
            this.advance(); // prefix word
            this.advance(); // length unit
            return {
              type: "quantity",
              value: number,
              unit: `${next.text}${inner.text}`,
              span: { start: t.start, end: inner.end },
            };
          }
        }
        if (next.kind === "identifier" && isCurrency(next.text)) {
          this.advance();
          return { type: "money", value: number, currency: next.text, span: { start: t.start, end: next.end } };
        }
        // `<number> <duration-unit>` → a duration (`3 days`). Disjoint from units
        // and currencies (day/week are none of those), so order doesn't matter.
        if (next.kind === "identifier" && isDurationUnit(next.text)) {
          this.advance();
          return { type: "duration", value: number, unit: next.text, span: { start: t.start, end: next.end } };
        }
        return number;
      }
      case "currency": {
        // Prefix money literal: `$50`. The glyph attaches to the number that
        // directly follows it (so `$50 + 20` is `($50) + 20`); anything else
        // after the glyph isn't a money literal and degrades the line to text.
        this.advance();
        const num = this.peek();
        if (num.kind !== "number") throw new ParseError();
        this.advance();
        const amount: Expression = {
          type: "numberLiteral",
          value: parseNumberLiteral(num.text),
          raw: num.text,
          span: spanOf(num),
        };
        return { type: "money", value: amount, currency: t.text, span: { start: t.start, end: num.end } };
      }
      case "identifier": {
        this.advance();
        // `identifier(` → a function call. The parser commits to a `call` for
        // ANY name (it never consults the function registry); the evaluator is
        // what resolves the name, so an unknown name surfaces as a runtime
        // `unknown-function` error rather than degrading the line to prose.
        if (this.peek().kind === "lparen") {
          this.advance(); // '('
          const args: Expression[] = [];
          if (this.peek().kind !== "rparen") {
            args.push(this.parseExpression(0));
            while (this.peek().kind === "comma") {
              this.advance(); // ','
              args.push(this.parseExpression(0));
            }
          }
          const close = this.expect("rparen");
          return { type: "call", name: t.text, args, span: { start: t.start, end: close.end } };
        }
        // No-paren call sugar: `sqrt 16` === `sqrt(16)`. Unlike the paren form,
        // this DOES consult the function registry — the function name is the
        // leading token, so without that gate any `<word> <word>` would be read
        // as a call and prose like "round trip" would break. Two guards keep it
        // prose-safe: the name must be a function that accepts one argument
        // (`acceptsBareCall`, so "date 2024" stays prose), and the next token
        // must begin a numeric operand (a number or currency glyph) — never a
        // bare identifier, so "round trip" / "min wage" stay text. The argument
        // binds like a prefix operator (PREFIX_BP): `sqrt 16 + 9` is
        // `(sqrt 16) + 9`. A single argument only; use `min(3, 5)` for several.
        if (acceptsBareCall(t.text) && this.startsBareCallArgument()) {
          const arg = this.parseExpression(PREFIX_BP);
          return { type: "call", name: t.text, args: [arg], span: { start: t.start, end: arg.span.end } };
        }
        return { type: "identifier", name: t.text, span: spanOf(t) };
      }
      case "lparen": {
        this.advance();
        const inner = this.parseExpression(0);
        const close = this.expect("rparen");
        return { type: "grouping", expr: inner, span: { start: t.start, end: close.end } };
      }
      case "operator": {
        if (t.text === "-" || t.text === "+") {
          this.advance();
          const operand = this.parseExpression(PREFIX_BP);
          return { type: "unary", op: t.text, operand, span: { start: t.start, end: operand.span.end } };
        }
        throw new ParseError();
      }
      default:
        throw new ParseError();
    }
  }
}

/**
 * Whether an expression already contains a convertible value (a quantity, money,
 * or duration literal) — the gate for `in`/`to`/`as`. A `call` is treated as
 * opaque (it yields a plain number in Phase 3). A bare identifier counts only when
 * `isConvertibleVar` says it names a quantity/money/duration defined above this
 * line, so converting a *variable* (`num = 200 usd` then `num in eur`) works while
 * prose stays prose — see ConvertibleVarPredicate and DESIGN → decisions.
 */
function containsConvertible(expr: Expression, isConvertibleVar: ConvertibleVarPredicate): boolean {
  switch (expr.type) {
    case "quantity":
    case "conversion":
    case "money":
    case "duration":
      return true;
    case "identifier":
      return isConvertibleVar(expr.name);
    case "percent":
      return containsConvertible(expr.value, isConvertibleVar);
    case "unary":
      return containsConvertible(expr.operand, isConvertibleVar);
    case "grouping":
      return containsConvertible(expr.expr, isConvertibleVar);
    case "binary":
      return (
        containsConvertible(expr.left, isConvertibleVar) || containsConvertible(expr.right, isConvertibleVar)
      );
    default:
      return false;
  }
}

/**
 * Whether an expression contains a numeric literal anywhere — the gate for a
 * labeled line. A trailing run only earns a result when it holds an actual number
 * ("flowers 4k", "chapter 5"), so a bare trailing word ("note to self") or a lone
 * reference stays prose. Mirrors the recursive shape of the predicates above.
 */
function containsNumber(expr: Expression): boolean {
  switch (expr.type) {
    case "numberLiteral":
      return true;
    case "identifier":
      return false;
    case "quantity":
    case "money":
    case "duration":
    case "percent":
      return containsNumber(expr.value);
    case "conversion":
    case "grouping":
      return containsNumber(expr.expr);
    case "unary":
      return containsNumber(expr.operand);
    case "binary":
      return containsNumber(expr.left) || containsNumber(expr.right);
    case "call":
      return expr.args.some(containsNumber);
  }
}

/**
 * The label path. When a line doesn't parse as a clean calculation from its first
 * token, retry from each later token: the earliest trailing run that parses to a
 * complete, number-bearing expression becomes the calculation, and the words before
 * it are a plain-text label ("flowers 4k + 200" → label "flowers", value 4,200).
 * Leading-label only — a calculation followed by trailing prose ("5 apples") still
 * degrades to text, so prose that merely ends in a word is unaffected. Returns
 * undefined when no such run exists (the line is ordinary prose).
 */
function tryParseLabeledExpression(
  tokens: Token[],
  isConvertibleVar: ConvertibleVarPredicate,
): Statement | undefined {
  for (let start = 1; start < tokens.length; start++) {
    const kind = tokens[start].kind;
    // Nothing left to be a calculation once we reach the line's end or a comment.
    if (kind === "eof" || kind === "comment") break;
    try {
      // slice keeps each token's original line-relative offsets (and the trailing
      // eof/comment), so the tail expression's span points into the real line —
      // the highlighter uses `expr.span.start` to colour only the calc, leaving
      // the label plain.
      const expr = new Parser(tokens.slice(start), isConvertibleVar).parseBareExpression();
      if (containsNumber(expr)) return { type: "labeledExpression", expr, span: expr.span };
    } catch {
      // This split doesn't parse; skip another label token and retry.
    }
  }
  return undefined;
}

/** Whether an expression already contains a percent — the gate for `of`. */
function containsPercent(expr: Expression): boolean {
  switch (expr.type) {
    case "percent":
      return true;
    case "quantity":
    case "money":
      return containsPercent(expr.value);
    case "conversion":
      return containsPercent(expr.expr);
    case "unary":
      return containsPercent(expr.operand);
    case "grouping":
      return containsPercent(expr.expr);
    case "binary":
      return containsPercent(expr.left) || containsPercent(expr.right);
    default:
      return false;
  }
}

function spanOf(t: Token): Span {
  return { start: t.start, end: t.end };
}

/**
 * Parses a single line's tokens into a Statement. Input that doesn't form a
 * valid calculation degrades to `{ type: "text" }` rather than erroring — prose
 * passes through untouched and only genuinely-malformed calc lines surface an
 * error downstream. This total-ness is required for a live, per-keystroke editor.
 */
export function parse(
  tokens: Token[],
  source: string,
  isConvertibleVar: ConvertibleVarPredicate = () => false,
): Statement {
  try {
    return new Parser(tokens, isConvertibleVar).parseStatement();
  } catch {
    // Not a clean calculation from the first token — but it may be a labeled line
    // ("flowers 4k"): a prose label followed by a calculation. Fall through to
    // plain text only when there's no number-bearing trailing run either.
    return tryParseLabeledExpression(tokens, isConvertibleVar) ?? { type: "text", raw: source };
  }
}
