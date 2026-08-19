import { createEnvironment, type Environment } from "../evaluator/environment.js";
import { evaluate, resolveIdentifier, type EvalContext } from "../evaluator/evaluator.js";
import { highlightSpans } from "../highlight/spans.js";
import { isMagnitudeWord, tokenize } from "../lexer/lexer.js";
import type { Token } from "../lexer/token.js";
import type { Statement } from "../parser/ast.js";
import { parse } from "../parser/parser.js";
import { isAggregateWord } from "../registry/aggregates.js";
import { lookupConstant } from "../registry/constants.js";
import { DEFAULT_RATES, isCurrency, type ExchangeRates } from "../registry/currencies.js";
import { isDurationUnit, isRelativeDateWord } from "../registry/dates.js";
import { isFunction } from "../registry/functions.js";
import { isKeyword, isPercentOfKeyword, isWordOperator } from "../registry/keywords.js";
import { isCubicPrefix, isUnitLike } from "../registry/units.js";
import type { LineResult, NotebookError, NotebookResult } from "../types.js";
import { blocksEqual, envSnapshotsEqual } from "../values/equality.js";
import { formatValue } from "../values/format.js";
import { isError, type Value } from "../values/value.js";

/**
 * Optional injected data for an evaluation — the single options bag the public
 * entry point takes. Both fields keep the engine pure: real-world state enters
 * only here, as data, never via a clock or network read inside the engine.
 */
export interface EvaluationContext {
  /**
   * Exchange-rate table for currency math. **Replaces** the static
   * `DEFAULT_RATES` wholesale when present (so tests are reproducible); omit it
   * to fall back to the default table.
   */
  rates?: ExchangeRates;
  /**
   * The current time as epoch milliseconds (UTC) for relative-date literals
   * (`today`, `tomorrow`, `now`, …). The one place real-world time enters; the
   * UI passes `Date.now()`, tests pass a fixed instant. When omitted those
   * literals don't resolve and read as plain words (never a clock read).
   */
  now?: number;
}

function evalContextFrom(ctx: EvaluationContext): EvalContext {
  // `block` is a per-line accumulator the fold rebuilds for each line (see
  // foldLine); the base context just seeds it empty.
  return { rates: ctx.rates ?? DEFAULT_RATES, now: ctx.now, block: [] };
}

/**
 * Whether an identifier carries meaning to the engine — a unit, currency,
 * duration unit, conversion/percent keyword, word-operator, magnitude word,
 * function, aggregate/relative-date word, constant, or a variable defined above.
 * Anything else is an unknown word (a label like "apples"). Purely structural
 * plus the env-above; it never depends on `now`/`block`, so — like the
 * convertible-variable predicate — identical source above yields an identical
 * verdict and the incremental session's prefix reuse stays sound.
 */
function isMeaningfulWord(name: string, env: Environment): boolean {
  return (
    isUnitLike(name) ||
    // Cubic prefix words (`cu`/`cubic`/`cb`) carry meaning as the head of a spaced
    // volume (`20 cu cm`), so they survive label-stripping like any unit word.
    isCubicPrefix(name) ||
    isCurrency(name) ||
    isDurationUnit(name) ||
    isKeyword(name) ||
    isWordOperator(name) ||
    isMagnitudeWord(name) ||
    isFunction(name) ||
    isAggregateWord(name) ||
    isRelativeDateWord(name) ||
    lookupConstant(name) !== undefined ||
    env.get(name) !== undefined
  );
}

/**
 * Whether the tokens kept so far end with a *value* that a trailing label can
 * annotate: a bare number, or a number-led quantity / money / duration / magnitude
 * literal (the unit / currency / duration-unit / magnitude word a number binds to).
 * This is what lets a label run start after `627263 kg` (value tail = the `kg`
 * unit), not only after a lone number — see `stripLabelWords`. Purely structural
 * over the registries; no `env`/`now` dependency, so the incremental session's
 * prefix reuse stays sound.
 */
function endsValue(out: Token[]): boolean {
  const last = out[out.length - 1];
  if (!last || last.kind !== "identifier") return last?.kind === "number";
  // An identifier ends a value only as the unit/currency/duration/magnitude word a
  // number bound to — i.e. the previous kept token is that number (`627263 kg`),
  // not a lone word.
  return (
    out[out.length - 2]?.kind === "number" &&
    (isUnitLike(last.text) || isCurrency(last.text) || isDurationUnit(last.text) || isMagnitudeWord(last.text))
  );
}

/** Whether the token right after position `i` is an unknown "label" word. */
function nextIsLabelWord(tokens: Token[], i: number, env: Environment): boolean {
  const next = tokens[i + 1];
  return next?.kind === "identifier" && !isMeaningfulWord(next.text, env);
}

/**
 * Whether `prev` leaves the parser expecting an operand next — right after a binary
 * operator, an open paren, or an assignment `=`. A label run is only dropped *before*
 * a value here (never at line start, which is left for the labeledExpression path).
 */
function inOperandPosition(prev: Token | undefined): boolean {
  return prev?.kind === "operator" || prev?.kind === "lparen" || prev?.kind === "equals";
}

/**
 * Whether the run of unknown "label" words starting at `i` is immediately followed
 * by a value — a number or a currency glyph (`appl 600000`, `big red 600000`,
 * `appl $600`). The run must begin with a label word (the caller guarantees it);
 * the words are glue in front of the number they annotate.
 */
function labelRunPrecedesValue(tokens: Token[], i: number, env: Environment): boolean {
  let j = i;
  while (tokens[j]?.kind === "identifier" && !isMeaningfulWord(tokens[j].text, env)) j++;
  const next = tokens[j];
  return next?.kind === "number" || next?.kind === "currency";
}

/**
 * Drops "label" words so a line still calculates around them, Numi-style —
 * `627263 kg of apples + 3737 + appl 600000` → `627263 kg + 3737 + 600000`. An
 * *unknown* identifier (one that's neither a number, an operator, nor a meaningful
 * word — a unit, currency, keyword, function, or variable in scope) is dropped when
 * it clearly annotates a value:
 *
 *  - right after a **number** (`3 apples + 2 oranges` → `3 + 2`, `2 more days` →
 *    `2 days` — the label is skipped and a real unit still binds);
 *  - the connective `of` / `от` joining a whole **value** (a number or a quantity /
 *    money / duration literal — see `endsValue`) to a label word (`627263 kg of
 *    apples`). This is label glue, not the percent-of operator — which only applies
 *    after a `%`, and a percent never ends a value, so `20% of 300` keeps its `of`;
 *  - a run of label words sitting **in operand position** right before a value
 *    (`... + appl 600000`), so a label reads as a prefix on the number it describes.
 *
 * A run keeps dropping once opened (`dropping`). Two things are deliberately left
 * intact: a bare `<number> <unit> <word>` with no `of` (`5 year plan`, `10 km run`)
 * reads adjectivally and stays prose; and a lone reference in operand position not
 * followed by a value (`y` in `x = y + 1`) is a genuine undefined variable, so it's
 * kept and still errors. A *leading* label (`budget 5 / 0`, `flowers 4k`) is also
 * left here for the labeledExpression path, which additionally suppresses its
 * errors. Dropped tokens vanish from parsing *and* highlighting at once, so a label
 * renders as plain prose rather than a red undefined reference.
 */
function stripLabelWords(tokens: Token[], env: Environment): Token[] {
  const out: Token[] = [];
  let dropping = false; // inside a label run (words vanish until the run ends)
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind === "identifier") {
      const prev = out[out.length - 1];
      if (!isMeaningfulWord(token.text, env)) {
        // A transparent label: continuing a run, right after a bare number, or a
        // label run immediately before a value in operand position. Drop it and
        // stay in the run so a multi-word label keeps dropping.
        if (
          dropping ||
          prev?.kind === "number" ||
          (inOperandPosition(prev) && labelRunPrecedesValue(tokens, i, env))
        ) {
          dropping = true;
          continue;
        }
      } else if (isPercentOfKeyword(token.text) && endsValue(out) && nextIsLabelWord(tokens, i, env)) {
        // `of`/`от` gluing a value to a following label word ("627263 kg of apples")
        // opens a label run — drop the connective and let its label words vanish.
        dropping = true;
        continue;
      }
    }
    out.push(token);
    dropping = false; // any kept token ends the current label run
  }
  return out;
}

/**
 * Folds a single line against the environment, mutating `env` on assignment.
 * This is the one place a line becomes a `LineResult`, shared by the full
 * `evaluateDocument` and the incremental session so the two can never diverge.
 *
 * The returned `LineResult` is **position-independent** — it carries no line
 * number (its spans/error use a placeholder `line`, stamped from array position
 * later in `assembleResult`). That's what lets the incremental session reuse the
 * same instance at a shifted index after an insert/delete.
 *
 * Highlight spans are generated **before** `evaluate` mutates the env, so the
 * scope predicate sees the env *above* this line (a name defined on line 5 is
 * not in scope on line 3). They're then dropped when the line turns out to carry
 * no value (`value === null`: blank, prose, or a lone unknown word) so prose
 * renders as ordinary text — the prose-awareness half of Phase 5's highlighting.
 * A full-line comment is the one null-valued line that keeps its span: it's a
 * comment, not prose, so its token still colours as a comment.
 *
 * `block` is the running total above this line (the values back to the last blank
 * line); it's spliced into a per-line `EvalContext` so aggregate words resolve
 * against it via the same `resolveIdentifier` the env/scope checks use.
 */
function foldLine(source: string, env: Environment, ctx: EvalContext, block: Value[]): LineResult {
  // Splice the block above this line into the otherwise-stable context, so the
  // shared resolveIdentifier (evaluate, the conversion gate, the highlighter) all
  // see the same aggregate values without any of them special-casing the words.
  const lineCtx: EvalContext = { ...ctx, block };
  const tokens = tokenize(source);
  // Drop unknown "label" words sitting right after a number (`3 apples` → `3`),
  // so a line calculates around them (Numi-style). The filtered stream feeds both
  // parsing and highlighting, so a dropped label renders as plain prose. env is
  // the env *above* this line, so a word naming a variable defined above is kept.
  const parseTokens = stripLabelWords(tokens, env);
  // The `in`/`to`/`as` gate is scope-aware: a bare identifier is convertible only
  // when it names a money/quantity value defined above this line, so `num = 200
  // usd` then `num in eur` converts while prose ("switch to min") stays prose. env
  // is still the env *above* this line here — evaluate() mutates it below.
  const ast = parse(parseTokens, source, (name) => {
    const resolved = resolveIdentifier(name, env, lineCtx);
    return (
      resolved !== undefined &&
      (resolved.kind === "money" || resolved.kind === "quantity" || resolved.kind === "duration")
    );
  });

  const candidateSpans = highlightSpans(parseTokens, (name) => resolveIdentifier(name, env, lineCtx) !== undefined);

  let value = evaluate(ast, env, lineCtx);
  if (isLoneUndefinedReference(ast, value)) {
    // A bare word like "lorem" parses as an identifier but reads as prose, not
    // a failed calculation — show no result and no error (Numi's behaviour).
    value = null;
  }
  if (ast.type === "labeledExpression" && value !== null && isError(value)) {
    // A labeled line ("flowers 4k") never shows an error: a stray number inside
    // prose that happens to parse into a bad calc reads as prose, not a red error.
    value = null;
  }

  const display = value === null ? null : formatValue(value);
  const error: NotebookError | null =
    value !== null && isError(value)
      ? // `line: 0` is a placeholder — the absolute line is stamped from array
        // position in `assembleResult` (keeps the LineResult position-independent).
        { line: 0, span: spanOfStatement(ast), code: value.code, message: value.message }
      : null;
  // A labeled line colours only its calculation; the leading prose label carries
  // no spans, so drop the ones that start before the expression does (they'd
  // otherwise mis-colour label words as undefined references).
  const scopedSpans =
    ast.type === "labeledExpression"
      ? candidateSpans.filter((span) => span.start >= ast.expr.span.start)
      : candidateSpans;
  // Prose (value === null) renders plain; everything else keeps its inline
  // colours. A full-line comment is the lone null-valued line that is NOT prose,
  // so it keeps its span (the lone comment token → the `comment` role).
  const highlights = value === null && ast.type !== "comment" ? [] : scopedSpans;

  return { source, ast, value, display, tokens, highlights, error };
}

/**
 * The block accumulator after a line, given the block above it. A **truly blank**
 * line (`empty`) resets the running total to `[]` — that's how a blank line marks
 * a new block. A result-bearing line (a usable, non-error value) appends its
 * value. Everything else — prose, comments, and error lines — leaves the block
 * unchanged: they contribute nothing to the total but, crucially, do **not** reset
 * it (only a blank line does). Returns a fresh array on append/reset and the same
 * reference otherwise, so a snapshotted `blockAfter` is never mutated downstream.
 */
function nextBlock(block: Value[], result: LineResult): Value[] {
  if (result.ast.type === "empty") return [];
  if (result.value === null || isError(result.value)) return block;
  return [...block, result.value];
}

/**
 * Assembles the flat projections the UI consumes from the per-line results.
 *
 * Absolute line numbers are stamped **here**, from each line's array position,
 * onto the flat `tokens` and `errors` projections (the only consumers that need
 * one — e.g. `notebook-demo` buckets spans by `span.line`). The per-line
 * `LineResult` stays position-independent (its spans/error carry a placeholder
 * `line`), so an incremental reuse of a `LineResult` at a shifted index still
 * projects the correct line here. The stamps are on fresh copies, never mutating
 * the (possibly reused) cached spans/error.
 */
function assembleResult(lines: LineResult[], variables: Record<string, Value>): NotebookResult {
  return {
    lines,
    variables,
    ast: lines.map((line) => line.ast),
    tokens: lines.flatMap((line, i) => line.highlights.map((span) => ({ ...span, line: i }))),
    evaluations: lines.map((line) => line.display),
    errors: lines.flatMap((line, i) => (line.error ? [{ ...line.error, line: i }] : [])),
  };
}

/**
 * The engine's single public entry point. Splits the document into lines and
 * folds an Environment top→bottom: each line is lexed, parsed, and evaluated
 * against everything defined above it. Pure, with no runtime dependencies.
 *
 * The optional `ctx` injects an exchange-rate table and/or the current time;
 * both default to "not provided" (rates fall back to `DEFAULT_RATES`, relative
 * dates don't resolve), so a host's bare `evaluateDocument(body, { now })`
 * call and tests stay simple while the core remains a pure function.
 */
export function evaluateDocument(text: string, ctx: EvaluationContext = {}): NotebookResult {
  const env = createEnvironment();
  const evalCtx = evalContextFrom(ctx);

  // Sequential by design — the fold is order-dependent: line N sees line N-1's
  // assignments (via env) and the block's running total (via block). Errors are
  // captured as data per line, never thrown.
  const lines: LineResult[] = [];
  let block: Value[] = [];
  for (const source of text.split("\n")) {
    const result = foldLine(source, env, evalCtx, block);
    block = nextBlock(block, result);
    lines.push(result);
  }

  return assembleResult(lines, env.snapshot());
}

/**
 * A stateful, incremental view over `evaluateDocument` (Phase 5, Part B). Created
 * once per editing session with a fixed `ctx` (so the captured `now`/`rates`
 * stay stable across keystrokes — no clock drift mid-edit), it caches each line's
 * `LineResult` plus the env *and block snapshots below it*. On `update`, it diffs
 * the new text against the cache from **both ends**: it reuses every line up to
 * the first changed one verbatim (the prefix), re-folds from there down, and —
 * once the fold's state (env + block) re-converges to the cached state inside a
 * run of source-identical trailing lines — splices the cached tail back in
 * verbatim (the suffix). A within-line edit therefore re-folds only the edited
 * line, not everything below it: the fold walks down until env + block match the
 * cache again (immediately, for an edit that doesn't change a value), then stops.
 * The block snapshot is what keeps aggregates correct under incremental edits: a
 * `sum` below the reused prefix resumes from exactly the running total a full
 * fold would have at that line, and the convergence check compares that running
 * total so a `sum` whose block changed is never wrongly spliced.
 *
 * Because a `LineResult` is position-independent (Phase 2.5 — it no longer embeds
 * an index; line numbers are stamped in `assembleResult` from array order), the
 * tail splice works **even when the line count changed** (insert/delete/Enter):
 * the cached suffix is aligned from the end and spliced at shifted indices, so an
 * inserted line only folds itself and re-uses every unchanged line below verbatim.
 *
 * The output is byte-for-byte identical to a fresh `evaluateDocument(text, ctx)`
 * (it's an optimisation, not a behaviour change); the reused prefix/suffix is
 * returned as the *same* `LineResult` object instances, which is how a test can
 * prove the fold short-circuited. Alongside the result, {@link NotebookSession.ids}
 * exposes a stable per-line id (a React key) that survives shifts — see there.
 */
export interface NotebookSession {
  update(text: string): NotebookResult;
  /**
   * Stable per-line ids, parallel to the most recent `update()`'s `lines`. An id
   * is assigned by source-**position** alignment (independent of whether the
   * `LineResult` instance was reused): an unchanged line keeps its id when an
   * insert/delete shifts it, an in-place edit keeps its id (so the renderer
   * updates the row rather than remounting it), and only a newly inserted line
   * mints a fresh id. Used as the React key so an insert/delete keeps the native
   * nodes of every unchanged line and mounts/unmounts only the delta.
   */
  ids(): number[];
}

interface CacheEntry {
  source: string;
  result: LineResult;
  /** Env snapshot *after* this line — i.e. the env above the next line. */
  envAfter: Record<string, Value>;
  /**
   * Block accumulator *after* this line — the running total above the next line.
   * The aggregate analogue of `envAfter`: snapshotting it lets the fold resume
   * the block at the first changed line. Reuse stays sound because identical
   * source above ⇒ identical env *and* identical block above.
   */
  blockAfter: Value[];
  /** Stable per-line id (React key). See {@link NotebookSession.ids}. */
  id: number;
}

// The fold's state *above the first line* — an empty env and an empty block. Used
// as the "state above index 0" so the suffix-convergence check has a well-defined
// comparand when the reused prefix is empty (a change at the very top).
const EMPTY_ENV: Record<string, Value> = {};
const EMPTY_BLOCK: Value[] = [];
const envAbove = (entries: CacheEntry[], index: number): Record<string, Value> =>
  index > 0 ? entries[index - 1].envAfter : EMPTY_ENV;
const blockAbove = (entries: CacheEntry[], index: number): Value[] =>
  index > 0 ? entries[index - 1].blockAfter : EMPTY_BLOCK;

export function createNotebookSession(ctx: EvaluationContext = {}): NotebookSession {
  const evalCtx = evalContextFrom(ctx);
  let entries: CacheEntry[] = [];
  // Monotonic id source. Only ever increases, so a freshly-minted id can never
  // collide with a reused one (all reused ids were minted earlier ⇒ smaller).
  let nextId = 0;

  return {
    ids: () => entries.map((entry) => entry.id),
    update(text: string): NotebookResult {
      const sources = text.split("\n");
      const prev = entries;
      const m = prev.length; // cached line count
      const n = sources.length; // new line count

      // Longest unchanged prefix: lines before this index have identical source,
      // so an identical env *and* block above them — their cached results hold.
      let reuse = 0;
      while (reuse < m && reuse < n && prev[reuse].source === sources[reuse]) {
        reuse++;
      }

      // Longest source-identical *suffix*, matched from the last line of each side
      // so it holds even when the line count changed: a new-array index `i` in the
      // suffix maps to cached index `i + delta`. `tailStart` is the first new-array
      // index of that suffix, and the candidate region for verbatim tail reuse.
      // Bounded by `min(m, n) - reuse` so it never overlaps the prefix. This is the
      // Phase 2.5 generalisation — because a LineResult is now position-independent
      // (no embedded index), a cached tail can be spliced at shifted indices, so an
      // insert/delete/Enter reuses the unchanged lines below the edit instead of
      // re-folding them.
      const delta = m - n;
      let s = 0;
      while (s < Math.min(m, n) - reuse && sources[n - 1 - s] === prev[m - 1 - s].source) {
        s++;
      }
      const tailStart = n - s;

      // Stable per-line ids, by source-POSITION alignment (see NotebookSession.ids).
      // Prefix keeps its cached id; suffix keeps its cached id shifted by `delta`; a
      // middle line front-aligned to a cached line keeps that id (an in-place edit
      // ⇒ React updates the row, not remount); a line past the cached middle is a
      // genuine insertion and mints a fresh id. Deleted lines simply drop theirs.
      const lineIds: number[] = new Array<number>(n);
      for (let i = 0; i < reuse; i++) lineIds[i] = prev[i].id;
      for (let i = tailStart; i < n; i++) lineIds[i] = prev[i + delta].id;
      for (let i = reuse; i < tailStart; i++) lineIds[i] = i < m - s ? prev[i].id : nextId++;

      // Resume the fold from the cached env- and block-below the last reused line.
      const env = createEnvironment(reuse > 0 ? prev[reuse - 1].envAfter : undefined);
      let block: Value[] = reuse > 0 ? prev[reuse - 1].blockAfter : [];
      const next: CacheEntry[] = prev.slice(0, reuse);
      for (let i = reuse; i < n; i++) {
        // Suffix convergence: once we're inside the source-identical tail AND the
        // fold's state (env + block) above line `i` matches the state above the
        // corresponding cached line `i + delta`, every remaining line folds to a
        // byte-for-byte identical result — splice the cached tail in verbatim (same
        // object identities) and stop. Sound by induction: foldLine is deterministic
        // in (source, env, block), so equal state + equal source ⇒ equal result all
        // the way down; the spliced entries keep their cached env/block snapshots, so
        // the final `variables` snapshot below is still correct. The `i >= tailStart`
        // guard (not merely per-line source equality) is load-bearing: it prevents
        // splicing over a *second* edit further down — if any trailing line changed,
        // `tailStart` sits past it, so no early convergence can reuse it. Re-checked
        // every iteration, so the fold re-anchors as soon as a shadowing assignment
        // restores the cached env even if an edit above perturbed a few lines first.
        // `envAbove`/`blockAbove` fall back to the empty base state at index 0, which
        // is the correct comparand when the edit reaches the very top (reuse === 0).
        if (
          i >= tailStart &&
          envSnapshotsEqual(envAbove(next, i), envAbove(prev, i + delta)) &&
          blocksEqual(blockAbove(next, i), blockAbove(prev, i + delta))
        ) {
          for (let j = i; j < n; j++) next.push(prev[j + delta]);
          break;
        }
        const result = foldLine(sources[i], env, evalCtx, block);
        block = nextBlock(block, result);
        next.push({ source: sources[i], result, envAfter: env.snapshot(), blockAfter: block, id: lineIds[i] });
      }

      entries = next;
      const lines = entries.map((entry) => entry.result);
      // sources is never empty ("".split("\n") === [""]), so there's always a last entry.
      const variables = entries[entries.length - 1].envAfter;
      return assembleResult(lines, variables);
    },
  };
}

function isLoneUndefinedReference(ast: Statement, value: Value | null): boolean {
  return (
    ast.type === "expression" &&
    ast.expr.type === "identifier" &&
    value !== null &&
    isError(value) &&
    value.code === "unknown-identifier"
  );
}

function spanOfStatement(ast: Statement): { start: number; end: number } {
  if (ast.type === "assignment") return ast.span;
  if (ast.type === "expression" || ast.type === "labeledExpression") return ast.expr.span;
  return { start: 0, end: 0 };
}
