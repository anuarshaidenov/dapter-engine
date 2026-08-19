import type { Token } from "./lexer/token.js";
import type { Statement } from "./parser/ast.js";
import type { ErrorCode, Value } from "./values/value.js";

/** A value formatted for display in the results gutter. */
export interface FormattedValue {
  /** The string the gutter shows, e.g. "100", "1,000,000". */
  text: string;
  /**
   * The plain, unformatted numeric value for copy-to-clipboard — no thousands
   * grouping, currency symbol, unit, or `%` (e.g. "1000000" for "1,000,000",
   * "1250.5" for "$1,250.50"). Undefined for kinds with no meaningful bare
   * number (datetime, duration, error); copy falls back to `text` there.
   */
  copyText?: string;
  /** The source value's kind, so the UI can style by type (e.g. errors red). */
  kind: Value["kind"];
}

export interface NotebookError {
  // Absolute line number — stamped from array position in `assembleResult` for the
  // flat `NotebookResult.errors` projection. A placeholder (0) on a per-line
  // `LineResult.error` (see `LineResult`).
  line: number;
  span: { start: number; end: number };
  code: ErrorCode;
  message: string;
}

/**
 * Highlight roles map to semantic theme tokens in highlight/spans.ts. They are
 * richer than token kinds (e.g. an identifier becomes `variable`); the semantic
 * upgrades — undefined reference → `error`, name → `function` — arrive with the
 * inline-highlighting work in a later phase.
 */
export type HighlightRole =
  | "number"
  | "variable"
  | "operator"
  | "function"
  | "unit"
  | "keyword"
  | "comment"
  | "error"
  | "plain";

export interface HighlightSpan {
  // Absolute line number. Meaningful ONLY in the flat `NotebookResult.tokens`
  // projection, where it's stamped from array position in `assembleResult`. On a
  // per-line `LineResult.highlights` span it is a placeholder (0) — the line is
  // implied by array order — which is what lets a `LineResult` be reused verbatim
  // at a shifted index (see `LineResult`).
  line: number;
  start: number; // line-relative
  end: number;
  role: HighlightRole;
}

/**
 * Everything known about a single line. The canonical per-line source of truth,
 * and — crucially — **position-independent**: it carries no line number of its
 * own (the absolute line is implied by its index in `NotebookResult.lines` and
 * stamped into the flat projections by `assembleResult`). That's what lets the
 * incremental session hand back the *same* instance for an unchanged line even
 * after an insert/delete shifts it, so the renderer can key on a stable id and
 * skip re-rendering it. The `line` fields on its `highlights`/`error` are
 * placeholders overwritten in the flat projections.
 */
export interface LineResult {
  source: string;
  ast: Statement;
  value: Value | null; // null for empty / text / prose lines
  display: FormattedValue | null; // what the gutter shows (null = nothing)
  tokens: Token[];
  // Scope/prose-aware highlight spans for inline colouring (Phase 5). Empty for a
  // prose line (value === null) so it renders as ordinary text. The flat
  // `NotebookResult.tokens` projection is just every line's `highlights` joined,
  // with each span's `line` stamped from array position.
  highlights: HighlightSpan[];
  error: NotebookError | null;
}

/**
 * The engine's single output. `lines` is canonical; `ast` / `tokens` /
 * `evaluations` / `errors` are flat projections over it, aligned by line index,
 * exposed because they map cleanly onto per-line rendering.
 */
export interface NotebookResult {
  lines: LineResult[];
  variables: Record<string, Value>; // final environment snapshot
  ast: Statement[];
  tokens: HighlightSpan[];
  evaluations: (FormattedValue | null)[];
  errors: NotebookError[];
}
