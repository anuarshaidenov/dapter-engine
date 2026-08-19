/** Line-relative source range, carried on every node for errors + highlighting. */
export interface Span {
  start: number;
  end: number;
}

/**
 * One statement === one line. A line is either nothing (`empty`), prose that
 * isn't a calculation (`text`, passed through untouched), a variable binding
 * (`assignment`), or a bare `expression`. This line-as-statement shape is what
 * makes the document a simple fold and keeps errors isolated per line.
 */
export type Statement =
  | { type: "empty" }
  | { type: "text"; raw: string }
  // A full-line `# ...` comment: carries no value (empty gutter) but is NOT
  // prose — its token still highlights as a comment. `text` is the raw slice
  // (including `#`), kept only for highlighting. A *trailing* comment doesn't
  // produce this node: the expression keeps its normal statement type and the
  // comment is dropped from the tree (see parser.ts / DESIGN → Comments).
  | { type: "comment"; text: string; span: Span }
  | { type: "assignment"; name: string; expr: Expression; span: Span }
  | { type: "expression"; expr: Expression }
  // A prose *label* followed by a calculation on the same line ("flowers 4k + 200",
  // "coffee $5"): the leading words are plain-text prose and the trailing
  // `expr` carries the value. `expr.span.start` marks where the label ends and the
  // calculation begins, so the renderer colours only the calc and leaves the label
  // as ordinary prose. Produced only when a line fails to parse as a clean
  // calculation from its first token but a trailing run of tokens parses to a
  // number-bearing expression — see parser.ts `tryParseLabeledExpression`.
  | { type: "labeledExpression"; expr: Expression; span: Span };

export type Expression =
  | { type: "numberLiteral"; value: number; raw: string; span: Span }
  | { type: "identifier"; name: string; span: Span }
  | { type: "unary"; op: string; operand: Expression; span: Span }
  | {
      // `op` is a glyph (`+ - * / ^`) or the `of` keyword (percent application).
      type: "binary";
      op: string;
      left: Expression;
      right: Expression;
      span: Span;
    }
  | { type: "grouping"; expr: Expression; span: Span }
  // ---- units & percentages (Phase 2) ----
  | { type: "quantity"; value: Expression; unit: string; span: Span } // 10 km
  | { type: "conversion"; expr: Expression; target: string; span: Span } // ... in mi / ... in eur
  | { type: "percent"; value: Expression; span: Span } // 20%
  // ---- currencies & functions (Phase 3) ----
  // `currency` is the raw glyph/code as typed ("$", "usd"); the evaluator
  // resolves it to a canonical code, mirroring how `quantity.unit` is resolved.
  | { type: "money"; value: Expression; currency: string; span: Span } // $50 / 50 usd
  // `name` is any identifier followed by `(` — the parser does NOT check it is a
  // real function; the evaluator looks it up and errors on `unknown-function`.
  | { type: "call"; name: string; args: Expression[]; span: Span } // round(x)
  // ---- dates & durations (Phase 4) ----
  // `<number> <duration-unit>` → a duration literal (`3 days`). The sibling of
  // `quantity`, but resolved against the duration-unit registry; `datetime`
  // literals need no node (they arrive via `date(...)` calls and relative-date
  // identifiers resolved by the evaluator).
  | { type: "duration"; value: Expression; unit: string; span: Span }; // 3 days
