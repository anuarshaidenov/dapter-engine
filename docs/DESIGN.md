# Notebook Engine — Design

> Status: **Phase 1 + Phase 2 + Phase 3 + Phase 4 + Phase 5 shipped.** Plain-text
> passthrough, assignment, references, arithmetic, **units, conversions,
> percentages, currencies, functions, dates, durations, relative-date
> literals, `#` comments, and line aggregates (`sum`/`average`/`prev`)** are
> implemented and tested, and the editor now has
> **scope/prose-aware inline token colouring** over a transparent `TextInput`, fed
> by an **incremental re-fold** engine that re-evaluates only from the first
> changed line. This
> document is the contract the implementation honors. It describes the
> architecture, the stable seams, the public types, and a playbook for adding
> features without rewrites.

> This document was written while the engine lived inside the däpter iOS app, and
> it stayed the contract through the extraction into this standalone package. A
> few passages still name that app's own files (`note-body-input.tsx` is its
> editor) as the reference host. Paths under `src/` refer to this repo.


## The one idea

We are **not** adding features to a text field. We are building a small,
line-oriented **calculation language**, and the note editor is just one
front-end for it. Once you accept that, "how do we avoid a pile of unmaintainable
regexes" stops being a styling question and becomes a standard
language-implementation question with decades of well-understood answers.

The closest precedents — Numi and Soulver — made exactly this reframe. Soulver's
author describes it as a "calculation language" with a real lexer, parser, and a
typed engine of _quantities_. Notion formulas are a typed expression language
with a function registry. None of them parse structure with regex.

The second load-bearing fact, specific to the Numi feel: it is **line-based**.
Each line is parsed on its own and evaluated against an environment that
accumulates from the lines above it. Variable scope is a left fold over lines.
This buys us, for free:

- **Error isolation** — a broken line 3 never kills line 5.
- **A trivial document parser** — split on `\n`.
- **Cheap incremental recompute later** — re-fold from the first changed line.

---

## Table of contents

1. [Goals & non-goals](#goals--non-goals)
2. [Data flow](#data-flow)
3. [Folder structure](#folder-structure)
4. [The three stable seams](#the-three-stable-seams)
5. [Public contracts](#public-contracts)
6. [The line model](#the-line-model)
7. [Parsing strategy (Pratt)](#parsing-strategy-pratt)
8. [The value type system](#the-value-type-system)
9. [Error handling philosophy](#error-handling-philosophy)
10. [Editor & persistence integration](#editor--persistence-integration)
11. [Syntax highlighting](#syntax-highlighting)
12. [Extensibility playbook](#extensibility-playbook)
13. [MVP scope vs. deferred](#mvp-scope-vs-deferred)
14. [Build vs. buy](#build-vs-buy)
15. [Testing](#testing)
16. [Open decisions](#open-decisions)
17. [Roadmap](#roadmap)

---

## Goals & non-goals

**Goals**

- A pure, **React-Native-free** engine. Zero `react-native` / `expo` imports.
  Testable in plain Node — same discipline as `src/db/schema.ts`, which is
  Node-loadable so drizzle-kit can read it.
- A single public entry point: `evaluateDocument(text) → NotebookResult`.
- Designed so units, currencies, percentages, dates, and functions are added
  as **data in registries**, not as grammar changes.
- Robust under partial/invalid input — a live editor calls this on every
  keystroke, so it must always return a result, never throw.

**Non-goals (for now)**

- Persisting parse results or ASTs. Engine output is **derived state**,
  recomputed from the note body. The body stays plain text in SQLite; the schema
  does not change.
- A general rich-text / block editor. Content is a flat string of lines.
- Cross-note references, real-time collaboration, or a plugin system. The
  registries are internal for now.

---

## Data flow

```
text ──split──▶ Line[]
                 │  thread an Environment top→bottom (a fold)
                 ▼
   per line:  lexer ──▶ Token[]          dumb scanner; regex is OK *here* only
                 │
              parser ──▶ Statement (AST)  Pratt / precedence climbing
                 │
           evaluator ──▶ Value            consults registries; writes env on assignment
                 ▼
   collect a LineResult { index, ast, value, tokens, error }
                 ▼
   NotebookResult { lines, variables, tokens, evaluations, errors }
```

`evaluateDocument` is one pure function. Everything else is internal. The UI
depends only on `NotebookResult`, so engine internals can churn freely.

---

## Folder structure

```
src/
  index.ts            # facade: evaluateDocument(text) -> NotebookResult. ONLY public surface.
  types.ts            # shared: Token, NotebookResult, LineResult, NotebookError, FormattedValue
  document/
    document.ts       # split into lines; run the per-line fold; thread the Environment
  lexer/
    lexer.ts          # text -> Token[]  (hand-written scanner)
    token.ts          # TokenKind
  parser/
    parser.ts         # Token[] -> Statement  (Pratt parser)
    ast.ts            # Statement / Expression node unions
  evaluator/
    evaluator.ts      # (Statement, Environment) -> Value
    environment.ts    # variable scope
    operations.ts     # how Values combine under + - * / etc. (the semantic core)
  values/             # the type system — the thing most designs under-model
    value.ts          # Value tagged union + constructors / guards
    format.ts         # Value -> FormattedValue (the gutter string)
    number.ts
    # quantity.ts, money.ts, percent.ts, datetime.ts ... added over time
  registry/           # the extensibility seam — mostly data, little logic
    units.ts          # unit definitions + dimensions (starts ~empty)
    functions.ts      # function signatures + impls (starts ~empty)
    constants.ts      # pi, e, ...
  highlight/
    spans.ts          # (Token[], isDefined) -> HighlightSpan[]; roleColor: role -> ThemeColor key
```

Notes on the shape:

- **`values/` and `registry/` are first-class.** They are where the design earns
  its scalability; do not let them get absorbed into the parser.
- **`highlight/` is an output, not a pipeline stage.** It consumes tokens (plus
  scope info), it does not parse.
- The originally-proposed `syntax/` folder is recast as `highlight/` — the
  _tokens_ come from the lexer; this layer only maps token roles to colors.

---

## The three stable seams

The whole strategy for "grows without rewrites" is to put the things that change
_often_ behind interfaces so the things that change _rarely_ never move.

1. **The lexer stays dumb and stable.** `km`, `usd`, `pi`, `round` are all just
   `identifier` tokens. The lexer never learns what a unit or function is. After
   the first week you should rarely touch it.

2. **Semantics live in registries, consulted at parse/eval time.** "Is `km` a
   unit? what does it convert to?" is a registry lookup, not a grammar rule.
   Adding parsecs, a currency, or `round()` is a **data entry**, never a parser
   change.

3. **Meaning lives in the `Value` type, not the parser.** The hard part of a
   calculator isn't parsing `1 + 2`; it's deciding what `10 km / 2 h` produces,
   what `$50 + 20%` means (Numi/Soulver define it as `$60`), or whether
   `2 kg + 3` is an error. Those rules live in `values/` + `operations.ts`,
   decoupled from syntax.

---

## Public contracts

These are the types the UI and tests depend on. Shapes shown in TypeScript
because **interfaces are architecture**; this is not the implementation.

### Tokens (for highlighting)

```ts
// lexer/token.ts
export type TokenKind =
  | "number"
  | "identifier" // includes units, currency codes, function names, keywords — all dumb identifiers
  | "operator" // + - * / ^  — the exact operator is in `text`
  | "lparen"
  | "rparen"
  | "comma" // ',' — function-argument separator (Phase 3)
  | "equals" // assignment '='
  | "percent" // '%' postfix (Phase 2)
  | "currency" // $ € £ glyph (Phase 3); which currency is resolved downstream
  | "eof"
  | "unknown"; // a char we don't recognize — kept, never crashes the lexer

// Note: there is deliberately NO `keyword` kind. Reserved words (in/to/as/of)
// stay `identifier`s and are resolved by text downstream — keeping the lexer dumb.

export interface Token {
  kind: TokenKind;
  text: string; // exact source slice
  start: number; // offset within its line (line-relative)
  end: number; // exclusive
}
```

Offsets are **line-relative**. The document layer pairs them with a line index;
the renderer works per line, so it never needs document-absolute offsets.

### AST

Every node carries a `span: { start: number; end: number }` (line-relative) for
error reporting and highlighting — omitted from the union below for readability.

```ts
// parser/ast.ts
export type Statement =
  | { type: "empty" } // blank line
  | { type: "text"; raw: string } // plain prose / unparseable → passthrough
  | { type: "comment"; text: string } // full-line "# ..." (shipped)
  | { type: "assignment"; name: string; expr: Expression }
  | { type: "expression"; expr: Expression };

export type Expression =
  | { type: "numberLiteral"; value: number; raw: string }
  | { type: "identifier"; name: string }
  | { type: "unary"; op: string; operand: Expression }
  | { type: "binary"; op: string; left: Expression; right: Expression }
  | { type: "grouping"; expr: Expression }
  // ---- added over time, parser-side ----
  | { type: "quantity"; value: Expression; unit: string } // 10 km
  | { type: "conversion"; expr: Expression; target: string } // ... in eur
  | { type: "percent"; value: Expression } // 20%
  | { type: "call"; name: string; args: Expression[] }; // round(x)
```

### Values (results)

```ts
// values/value.ts
export type Value =
  | { kind: "number"; value: number }
  | { kind: "error"; code: ErrorCode; message: string }
  // ---- shipped in Phase 2 ----
  // `value` is in base units (meter/gram/second); `dimension` is the exponent
  // vector used for compatibility; `unit` is a separate DisplayUnit recording
  // how to render (so "6 km / 2 s" keeps "km/s", not normalised "m/s").
  | { kind: "quantity"; value: number; dimension: Dimension; unit: DisplayUnit }
  | { kind: "percent"; value: number } // 20 means "20%"
  // ---- shipped in Phase 3 ----
  // `value` is kept in the money's OWN `currency` (not a base) — conversion
  // needs a specific A→B rate, not a scale to base units. See operations.ts.
  | { kind: "money"; value: number; currency: string }
  // ---- shipped in Phase 4 ----
  // `datetime` is a raw UTC instant (epoch ms); `duration` is a span (ms). A
  // *dedicated* `duration` (not a reused time-quantity) so it can format
  // pluralised + compound ("3 days", "1 day 12 hours"); a pure time-quantity
  // coerces to a duration in date math, keeping "5 hours" and "3 days" consistent.
  | { kind: "datetime"; epochMs: number }
  | { kind: "duration"; ms: number };

export type ErrorCode =
  | "unknown-identifier"
  | "syntax"
  | "type-mismatch" // e.g. "1 km + 1 kg", a missing exchange rate, bad fn args
  | "division-by-zero"
  | "unknown-unit"
  | "unknown-function"; // e.g. "foo(3)" — Phase 3
```

Phase 1 shipped only `number` and `error`; Phase 2 added `quantity` and
`percent`; Phase 3 added `money`; Phase 4 added `datetime` and `duration` — each
a new variant without retrofitting any pipeline stage, exactly the payoff the
seams promised. The decimal question the
shape anticipated (`0.1 + 0.2`) is, for now, answered by display rounding inside
`format.ts`; if a true decimal kernel is ever needed it swaps in **inside
`Value`** with no consumer change. That encapsulation is the point.

### The result

```ts
// types.ts
export interface NotebookResult {
  lines: LineResult[]; // canonical, per-line source of truth
  variables: Record<string, Value>; // final environment snapshot

  // Derived flat projections, aligned by line index — convenience for the UI.
  // ast === lines.map(l => l.ast); evaluations[i] === lines[i].display; etc.
  ast: Statement[];
  tokens: HighlightSpan[];
  evaluations: (FormattedValue | null)[];
  errors: NotebookError[];
}

export interface LineResult {
  index: number;
  source: string;
  ast: Statement;
  value: Value | null; // null for text/empty lines
  display: FormattedValue | null; // what the right gutter shows
  tokens: Token[];
  highlights: HighlightSpan[]; // Phase 5: scope/prose-aware inline-colour spans
  error: NotebookError | null;
}

export interface FormattedValue {
  text: string; // "100", "60 km/h", "$1,250.00"
  kind: Value["kind"]; // lets the gutter style by type
}

export interface NotebookError {
  line: number;
  span: { start: number; end: number };
  code: ErrorCode;
  message: string;
}

export interface HighlightSpan {
  line: number;
  start: number; // line-relative
  end: number;
  role: HighlightRole;
}

// Mapped to ThemeColor keys in highlight/spans.ts (a local union of token names).
export type HighlightRole =
  | "number"
  | "variable"
  | "operator"
  | "function"
  | "unit"
  | "keyword"
  | "error"
  | "plain";
```

`lines` is the single source of truth; `ast` / `tokens` / `evaluations` /
`errors` are flat views over it, exposed because the requested API asked for
them and they map cleanly to per-line rendering.

### Environment

```ts
// evaluator/environment.ts
export interface Environment {
  get(name: string): Value | undefined;
  set(name: string, value: Value): void;
  snapshot(): Record<string, Value>;
}
```

Threaded top→bottom as a fold. A thin `Map` wrapper, now with an optional
`createEnvironment(initial?)` seed — the "rollback" half the interface promised,
used by the incremental engine to restore the env _above_ a changed line and
resume the fold there.

### Incremental session & role→colour (Phase 5)

```ts
// document/document.ts — a stateful, incremental view over evaluateDocument.
export interface NotebookSession {
  update(text: string): NotebookResult; // byte-for-byte === evaluateDocument(text, ctx)
}
export function createNotebookSession(ctx?: EvaluationContext): NotebookSession;

// highlight/spans.ts — the pure role → theme-token-KEY map (no colour values).
export function roleColor(role: HighlightRole): ThemeColor;
```

`createNotebookSession` captures `ctx` once (so `now`/`rates` stay stable across
keystrokes) and caches each line's `LineResult` plus the env snapshot below it;
`update` reuses the unchanged prefix verbatim and re-folds only from the first
changed line down. `roleColor` returns a `ThemeColor` **key** — the renderer
resolves it against the live light/dark theme, keeping the engine RN-free.

---

## The line model

`document.ts` splits the text on `\n` and folds:

```
env = empty
for each line, in order:
  tokens    = lex(line)
  statement = parse(tokens)        // may be 'text' if it isn't an expression
  value     = evaluate(statement, env)   // assignment writes into env
  record LineResult
```

Two consequences worth stating explicitly:

- A line that isn't a calculation (e.g. `lorem`) parses to `{ type: 'text' }`,
  evaluates to `null`, and renders as plain prose with an empty gutter. Plain
  text passthrough is not a special case bolted on — it's the default branch.
- References resolve naturally because `env` already contains everything defined
  above. `ipsum = lorem * 2` reads `lorem` from `env`, which line 1 wrote.

---

## Parsing strategy (Pratt)

Use a **Pratt parser** (top-down operator precedence / precedence climbing) from
day one. Reasons:

- Correct precedence and associativity for free (`1 + 2 * 3`, right-assoc `^`).
- Adding an operator is a **one-line entry** in the precedence table.
- The conversion keywords units/currencies need (`in`, `to`, `as`, `of`, `per`)
  slot in as ordinary infix operators later — no structural rewrite.

A line is parsed as: optional `identifier '='` prefix (→ assignment), then a
single expression. If the leading tokens don't form a valid expression, the line
degrades to `{ type: 'text' }` rather than erroring — see below.

The **lexer may use regex**; the parser may not. Regex has no recursion and no
precedence, so it cannot handle nested parens or `10 km + 5 m`. The rule is:
regex (or a hand scanner) at the lexer boundary only, never for structure.

---

## The value type system

`operations.ts` is the semantic core: a set of rules for how two `Value`s
combine under each operator. MVP only needs `number ∘ number`. The design lets
us layer on, e.g.:

- `quantity + quantity` → same-dimension add (convert to a common base first);
  mismatched dimensions → `type-mismatch` error.
- `quantity * number` → scale; `quantity / quantity` → either a dimensionless
  number or a new compound dimension (`km / h`).
- `money + percent` → `money` (the `$50 + 20% = $60` rule).
- `number ∘ number` → `number`.

Quantities use **dimensional analysis**: a `Dimension` is a vector of base-unit
exponents (length, mass, time, …). Units in the registry are scale factors to a
base unit. Conversion is multiplication; addition requires equal dimensions.
This is the same machinery `js-quantities` / mathjs units use.

Formatting (`values/format.ts`) turns a `Value` into the gutter string and is the
only place locale/precision/currency-symbol concerns live.

---

## Error handling philosophy

A live editor evaluates on every keystroke, so the engine must be total:

- **Errors are data, never thrown across line boundaries.** A failing line
  yields a `{ kind: 'error' }` value and a `NotebookError`; the fold continues.
- **Partial results always return.** If line 4 references an undefined variable,
  line 4 shows an error in its gutter, but lines that don't depend on it still
  compute.
- **Unparseable ≠ error.** `lorem` is just text, not a syntax error. Only input
  that _looks_ like a calculation but is malformed (e.g. `5 +`) surfaces an
  error, and even then it's scoped to that line.

---

## Editor & persistence integration

How this lands in the existing app without breaking established patterns:

- **The body stays plain text (Markdown) in SQLite. Schema unchanged.** Engine
  output is derived; recompute it on load from `note.body`. Never persist ASTs
  or results.
- **Inputs stay uncontrolled (`defaultValue`).** This is a hard rule in
  `CLAUDE.md` — a controlled value fights `useLiveQuery` re-renders for the
  caret. The engine output renders in **sibling views** (gutter / overlay), and
  never feeds back into the `TextInput`'s value.
- **On `onChangeText`:** keep the existing 400ms debounced SQLite save _and_ run
  the engine. For small documents `evaluateDocument` is sub-millisecond, so it
  can run synchronously on the change handler and update a results view via
  local state. If profiling ever shows jank, move it behind its own short
  debounce or off the keystroke path — the engine's purity makes that a local
  change.

---

## Syntax highlighting

Two problems of very different difficulty. Ship the easy one first.

### Right-gutter results — easy, do first

A separate `<Text>` column aligned to lines, fed by `evaluations[lineIndex]`.
It's a sibling view, never touches the `TextInput` value, so it doesn't fight the
uncontrolled-input/caret pattern. This delivers ~80% of the Numi feel at ~20% of
the risk.

One wrinkle: aligning the gutter to _wrapped_ lines needs layout info
(`onTextLayout`). For MVP, align per logical line and accept that very long
wrapped lines are imperfect.

### Inline token coloring — shipped (Phase 5)

React Native can't cleanly style ranges inside a single editable value. The
shipped technique is a **transparent multiline `<TextInput>` layered over a
`<Text>` overlay**: the input renders on top with `color: "transparent"` (so its
caret + selection stay visible above the colours), and a sibling `<Text>` behind
it reconstructs the whole body as a flat run of per-token coloured `<Text>` spans
inside one parent — gaps and newlines included, so it wraps byte-for-byte like
the input. Both share one `body` style (size, line-height, weight, `padding: 0`,
`paddingRight: GUTTER_WIDTH`) so glyphs sit pixel-aligned. The overlay is derived
state, never the input's `value`, so the uncontrolled-input/caret rule holds.

Token **roles are upgraded with semantic info** _inside the fold_, where the
env-above each line is in hand: an `identifier` is `function` before `(`,
`variable` as an assignment target (before `=`), a `unit`/`keyword` by registry,
else a **reference** that is `variable` if it resolves in scope and `error` if
not — using the evaluator's own `resolveIdentifier`, so an `error` span is
exactly an `unknown-identifier`. **Prose-awareness** is the value of the line: a
line whose `value` is `null` (blank, plain text, or a lone unknown word like
"lorem") emits **no** spans and renders as ordinary text. Spans stay decoupled
from the AST — the renderer never walks a tree.

`highlight/spans.ts` maps `role → ThemeColor` key (`roleColor`) — numbers `text`,
references/functions the brand `link`/`primary`, units `success`, keywords
`warning`, operators `textSecondary`, errors `destructive` — and the renderer
resolves the key against the live theme.

> **SDK 57 / RN 0.86 validation (per `AGENTS.md`):** the versioned `TextInput` /
> `Text` docs confirm nested styled `<Text>` _inside_ a `TextInput` is not the
> supported path (use an overlay); the caret is driven by `selectionColor`
> (iOS caret + selection), `cursorColor` (Android), and — because CSS
> `caret-color` otherwise inherits the transparent text colour and vanishes — the
> react-native-web `caretColor` prop on web; `multiline` + `textAlignVertical:
"top"` + `padding: 0` start text top-left consistently. Known caveat: during
> IME composition the marked (pre-commit) text is transparent until `onChangeText`
> fires, so CJK marked-text styling is momentarily invisible; committed text
> always renders. Soft-wrapped lines colour correctly (the overlay shares the
> text flow) even though the right _gutter_ still aligns per logical line.

---

## Extensibility playbook

Concrete walkthroughs proving the seams hold. Each is a small, local change.

### Add a binary operator (e.g. `^` power)

1. Lexer already emits it as an `operator` token (it's just punctuation).
2. Add one precedence entry to the Pratt table (right-associative).
3. Add a `number ^ number` case in `operations.ts`.

No new files. ~3 edits.

### Add a unit (e.g. `km`)

1. Add a registry row: `{ name: 'km', dimension: length, factor: 1000 }`
   (relative to base meter).
2. The parser already recognizes `<number> <identifier>` as a candidate
   `quantity` by asking the unit registry — no grammar change.
3. Arithmetic and conversion (`in` / `to`) come for free from the dimensional
   rules already in `operations.ts`.

Pure data. The lexer and grammar do not move.

### Add a function (e.g. `round(x)`)

1. Register `{ name: 'round', arity: 1, impl }`.
2. The parser already produces `call` nodes for `identifier(args)`.
3. The evaluator looks the name up in the function registry and applies it.

Pure data.

### Add a whole new value type (e.g. dates)

The largest change, and still localized:

1. Add a `Value` variant (`datetime` / `duration`).
2. Add formatting in `values/format.ts`.
3. Add combination rules in `operations.ts` (`datetime + duration → datetime`).
4. Optionally add literal parsing (`today`, `next friday`) as keywords backed by
   the registry.

No change to the lexer's token kinds or the core expression grammar.

---

## Shipped scope vs. deferred

**Phase 1 (shipped)** — plain-text passthrough, assignment, references,
arithmetic:

- Lexer (numbers, identifiers, `+ - * / ^`, parens, `=`).
- Pratt parser → `Statement`.
- Evaluator + `Environment` fold.
- `evaluateDocument` facade returning the full `NotebookResult` shape.
- The right-gutter results renderer.

**Phase 2 (shipped)** — units & percentages, added purely by extending the
`Value` union, `operations.ts`, and a new `registry/`, with **no parser-core
rewrite** and **no lexer token-kind churn** beyond a single `percent` glyph:

- `quantity` and `percent` `Value` variants; dimensional analysis (exponent
  vectors over length/mass/time) in `operations.ts`.
- `registry/units.ts` (length/mass/time, with aliases + base-relative factors)
  and `registry/keywords.ts` (`in`/`to`/`as`/`of`), consulted at parse time —
  the lexer stays dumb (`km` is still an `identifier`).
- Parser: `<number> <unit>` → `quantity`, reserved `in`/`to`/`as` → `conversion`
  (binds below `+ -`), `%` postfix → `percent`, `of` for percent application.
- Quantity-aware formatting (`10.005 km`, `3 m/s`, `20%`) and highlight roles
  (`unit`, `keyword`).

**Phase 3 (shipped)** — currencies & functions, again purely by extending the
`Value` union, `operations.ts`, and three new registries, with **no parser-core
rewrite** and only two new lexer glyph kinds (`currency`, `comma`):

- `money` `Value` variant; currency-aware arithmetic in `operations.ts`
  (`money ± money` with cross-currency conversion, `money * / number`,
  `money / money → number`, `money ± percent`, `percent of money`).
- `registry/currencies.ts` (USD/EUR/GBP with symbol + code + aliases, an injected
  `ExchangeRates` table + a static `DEFAULT_RATES`, and `convertCurrency`),
  `registry/functions.ts` (`round`/`sqrt`/`abs`/`min`/`max`, arity + pure impl),
  and `registry/constants.ts` (`pi`/`e`/`tau`).
- Parser: `currency` prefix (`$50`) and `<number> <code>` suffix (`50 usd`) →
  `money`; `in`/`to`/`as` now also convert money to a currency target; any
  `identifier(` → a `call` node (the parser never consults the function
  registry — the evaluator resolves the name, so unknown → `unknown-function`).
- Money formatting (`$1,250.00`, symbol + 2 decimals + grouping) and highlight
  roles (currency → `unit`, call name → `function`).
- `evaluateDocument(text, rates?)` gained an optional rate table; the editor's
  existing one-arg call is unchanged.

**Phase 4 (shipped)** — dates, durations & relative-date literals, again purely
by extending the `Value` union, `operations.ts`, and a new registry, with **no
parser-core rewrite** and **no new lexer token kind** (the lexer stayed fully
dumb — `today`, `days`, `date` are all `identifier`s):

- `datetime` (epoch ms, UTC) and a dedicated `duration` (ms) `Value` variant;
  date/duration arithmetic in `operations.ts` (`datetime ± duration → datetime`,
  `datetime - datetime → duration`, `duration ± duration → duration`,
  `duration * / number`, `duration / duration → number`), with a pure
  time-quantity coerced to a duration so `5 hours` and `3 days` interoperate.
- `registry/dates.ts`: relative-date keywords (`today`/`tomorrow`/`yesterday`/
  `now`) resolved against an **injected** `now`; duration units (`day`/`week`);
  and the pure `utcDate` constructor. `date(y, m, d)` is a `date` entry in the
  **function** registry — reusing the Phase 3 `call` machinery, no lexer change,
  sidestepping the `2024-01-15`-lexes-as-subtraction trap.
- Parser: `<number> <duration-unit>` → a new `duration` node (sibling of
  `quantity`/`money`). Datetime literals need no node — they arrive via `date()`
  calls and relative-date identifiers resolved by the evaluator.
- Datetime/duration formatting (`Jan 15, 2024`; compound `1 day 12 hours`) and
  highlight roles (duration units → `unit`, relative words → `keyword`).
- `evaluateDocument`'s 2nd parameter evolved from `rates?` into an options bag
  `{ rates?; now? }`; `now` is the single point real-world time enters (the UI
  passes `Date.now()`), so the engine never reads a clock.

The gutter renderer needed **no changes** across Phases 2, 3, _and_ 4 — it styles
error vs. non-error and reads `evaluations`, both of which every new value kind
(`datetime`, `duration`) satisfies.

**Phase 5 (shipped)** — inline token colouring & incremental recompute, the first
phase that touches the editor UI heavily, built **without** any change to the
lexer/parser/evaluator core, `evaluateDocument`'s signature, the DB schema, or
persistence (the body stays plain text; everything is derived state):

- **Part A — inline colouring.** Span generation moved _into the fold_
  (`document.ts`) where the env-above each line is available, so roles are
  **scope-aware** (undefined reference → `error`, via the evaluator's shared
  `resolveIdentifier`) and **prose-aware** (a line whose `value` is `null` emits
  no spans). `highlightSpans` gained an `isDefined` predicate; `LineResult` gained
  a cached `highlights` field; `highlight/spans.ts` gained the pure `roleColor`
  (`role → ThemeColor` key). The editor (`note-body-input.tsx`) renders a
  transparent multiline `TextInput` over a `Text` overlay of coloured spans
  sharing one metrics style, with the right-gutter results renderer untouched.
  Validated against the SDK 57 / RN 0.86 docs (see "Syntax highlighting").
- **Part B — incremental recompute.** `createNotebookSession(ctx)` caches each
  line's `LineResult` + the env snapshot below it and, on `update(text)`, reuses
  the unchanged prefix verbatim and re-folds only from the first changed line
  down (`createEnvironment(initial?)` restores the env-above). Output is
  byte-for-byte identical to a fresh `evaluateDocument` — proven by a 400-edit
  random battery plus first/middle/last/insert/delete cases, with a short-circuit
  test asserting reused prefix lines are the _same object instances_. The editor
  uses a session so `now` is captured once per note (no clock drift mid-edit).

**Converting a variable** (`num = 200 usd` then `num in eur`; `d = 100 km` then
`d in mi`) — reusing Phase 5's "env-above is available inside the fold" insight.
The `in`/`to`/`as` gate previously required a _literal_ quantity/money in the
expression tree, so a bare identifier never converted (the original Phase 2
deferral). The fix is small because the fold already has the env above each line:
`parse` gained an optional `ConvertibleVarPredicate`, and `document.foldLine`
backs it with `resolveIdentifier` filtered to `money`/`quantity` kinds. So a bare
identifier passes the gate **only** when it names a convertible value defined
above — `num in eur` converts, a number-valued `x in eur` stays prose, and
undefined prose ("switch to min", where `min` is a unit) stays prose with no
spurious error. The predicate is a pure function of `(name, env-above)`, so the
incremental session's prefix reuse (identical source ⇒ identical env-above)
stays sound and output remains byte-for-byte identical. The evaluator was already
capable (`applyConversion` handles a resolved money/quantity); only the parse gate
needed to widen.

**Designed-for, not built yet:**

- A true decimal kernel behind `Value` (only if display rounding proves
  insufficient — see decisions).
- _Calendar_-exact months/years (`today + 1 month` landing the same date next
  month). `month`/`year` now exist as **average-length** durations — enough for
  conversions (`1 month in days`) and approximate date math — but a fixed-ms span
  can't model calendar arithmetic exactly (see Phase 4 decisions). Richer
  natural-language dates (`next friday`, `in 3 days`) are also still open.
- Temperature units (offset/affine conversion — see open decisions).

The skeleton (all pipeline stages, the `Value` union shape, the registry
interfaces) existed from day one. Phases 2 and 3 both confirmed the bet: only the
flesh was added — no stage had to be retrofitted, which is the failure mode we
explicitly designed against.

---

## Build vs. buy

Build the lexer/parser/evaluator ourselves:

- Numi-style natural syntax (`20% of 300`, `1k`, `100 usd in eur`,
  `next friday`) doesn't fit a general expression library's grammar.
- We need full control over token output (for highlighting) and error shape (for
  the live editor) — libraries like mathjs don't expose those cleanly, and
  mathjs is heavy for an RN bundle.

Later, we **may** borrow a small **decimal / units math kernel** _behind_ the
`Value` layer (for money precision or a ready-made unit table). The fact that we
can swap that in without touching parser, evaluator API, or UI is the whole
payoff of encapsulating numerics inside `Value`.

---

## Testing

The engine is pure and RN-free, so it's trivially unit-testable in Node.
**Vitest** is configured (`vitest.config.ts`, scoped to `src/**`, no aliases and no
setup file); run with `pnpm test`. Tables of `(input, expected)` cases
per layer, all currently green:

- Lexer (`__tests__/lexer.test.ts`): string → token kinds + spans; `%` →
  `percent`; `$`/`€` → `currency`; `,` → `comma`; `#` → a single `comment` token
  to EOL (full-line + trailing, with spans); units/codes/keywords stay
  `identifier` (the lexer-is-dumb invariant).
- Parser (`__tests__/parser.test.ts`): tokens → AST shape; `<number> <unit>` →
  `quantity`, `<number> <code>` / `$n` → `money`; conversion binds below `+ -`;
  `%`/`of` nodes; `identifier(` → `call` for any name; full-line `#` → `comment`
  while a trailing `#` is ignored (the line keeps its type); malformed input →
  `text` or scoped error.
- Units / percent (`__tests__/units.test.ts`, `percent.test.ts`): every Phase 2
  acceptance criterion, dimensional errors, and prose-with-keywords passthrough.
- Money (`__tests__/money.test.ts`): every Phase 3 currency criterion, money
  arithmetic, cross-currency conversion via injected rates, missing-rate and
  cross-kind errors, the default table, and the `pounds`-stays-a-weight collision.
- Functions (`__tests__/functions.test.ts`): each function, composition/nesting,
  arity and non-number errors, `unknown-function`, and the constants registry;
  plus the no-paren call sugar (`sqrt 16` === `sqrt(16)`, aliases, prefix-operator
  precedence, prose like "round trip" staying text, the multi-arg-only `date`
  staying prose, and a sign-led arg needing parens).
- Dates (`__tests__/dates.test.ts`): every Phase 4 acceptance criterion against a
  fixed injected `now`; `date(y, m, d)`; duration arithmetic and compound
  formatting; the time-quantity↔duration consistency bridge; nonsense-combination
  errors; month/year-deferred and relative-word prose passthrough; env-shadowing;
  and a determinism guard asserting `Date.now()` is never called.
- Aggregates (`__tests__/aggregates.test.ts`): `sum`/`total`, `average`/`avg`,
  and `prev`/`previous` over numbers, money, and quantities; block reset on a
  blank line, with comment / prose / error lines contributing nothing yet _not_
  resetting; aggregate results joining the block (`prev` after a `sum`); a
  mixed-kind block → `type-mismatch`; an empty block → prose (and `sum + 1` →
  error, the non-lone case); and `sum = 5`/`total = …`/`prev = …` env-shadowing.
- Highlight (`__tests__/highlight.test.ts`): unit/keyword/variable/currency/
  function role mapping (functions disambiguated by a trailing `(`); duration-unit
  (`days` → `unit`), relative-word (`today` → `keyword`) and aggregate-word
  (`sum`/`total` → `keyword`, with a lone empty-block aggregate emitting no spans);
  Phase 5 adds scope-awareness (assignment target → `variable`, reference-defined-
  above → `variable`, undefined reference → `error`, reference-defined-_below_
  still `error`, constants → non-error) and prose-awareness (blank / unparseable /
  `<number> <word>` / lone-unknown-word lines emit no spans); a full-line `#` →
  `comment` (kept despite a null value) and a trailing `#` → `comment` alongside
  the expression's own roles.
- Incremental (`__tests__/incremental.test.ts`, Phase 5): every
  `(document, edit)` pair — first/middle/last edit, insert, delete, prose↔calc,
  shrink-to-empty, injected now/rates, and aggregate-specific edits (a value
  changing above a textually-identical `sum`, a blank line moving a block
  boundary, a shadowing assignment appearing) — re-folds to a result that
  deep-equals a fresh `evaluateDocument`; a 400-step randomised (seeded) edit
  battery (its line pool now including aggregate + blank lines) holds the same
  invariant; short-circuit tests assert the unchanged prefix is returned as the
  _same_ `LineResult` instances, and that an aggregate below a changed value is a
  _fresh_ object recomputed to the new running total.
- Word operators (`__tests__/word-operators.test.ts`): `times`/`plus`/`minus`/
  `over` evaluate as their symbol, case-insensitive, parse to the same binary node,
  honour precedence (`times` over `plus`) and mix with punctuation, compose with
  variables, colour as `operator`, and a lone word in prose ("rang 8 times")
  degrades to text.
- End-to-end (`__tests__/document.test.ts`): multi-line documents →
  `NotebookResult`; a trailing `#` leaves the expression result intact and a
  full-line `#` shows an empty gutter without breaking the fold.

---

## Decisions

### Resolved in Phase 2

- **Result unit of a binary op:** a same-dimension `+`/`-` adopts the **left**
  operand's display unit (`10 km + 5 m → 10.005 km`, `5 m + 1 km → 1,005 m`).
  `*`/`/` build a compound unit from both operands (`6 m / 2 s → 3 m/s`) and
  collapse to a plain `number` when dimensions fully cancel (`6 m / 2 m → 3`).
- **Quantities store base units, render via a `DisplayUnit`.** `value` is in
  meter/gram/second; the `DisplayUnit` (a list of unit-power `terms` plus a
  combined `factor`) records what to print, so the units the user typed survive
  (`6 km / 2 s` stays `km/s`). Compound formatting is intentionally minimal —
  numerator·terms over `/` denominator·terms, e.g. `m/s`, `1/s`, `m^2`. Fuller
  normalisation/ordering can wait.
- **Conversion keywords:** `in` / `to` / `as`, producing a `conversion` node.
  They bind **below `+ -`** (precedence 5), so `10 km + 5 m in mi` is
  `(10 km + 5 m) in mi`. To avoid mis-reading prose ("note to self") as a
  calculation, a conversion is only recognised when the left side already
  contains a quantity **and** the target is a registered unit; otherwise the
  line degrades to plain text. Converting a _variable_ (`d = 100 km` then
  `d in mi`, or `num = 200 usd` then `num in eur`) now works too: `parse` takes
  an optional `ConvertibleVarPredicate`, and `document.foldLine` backs it with
  the env _above_ the line, so a bare identifier counts as convertible only when
  it names a quantity/money defined earlier — keeping prose like "switch to min"
  as text. (See "Converting a variable", below.)
- **Inch vs. the `in` keyword:** `in` is reserved as a conversion keyword, so
  the inch unit is written `inch` / `inches`. This removes the only unit↔keyword
  name collision in the requested set.
- **Percent (`%` postfix → `percent`) semantics:**
  - `x + p%` / `x - p%` → markup/discount of the base `x` (`50 + 20% = 60`,
    `200 - 10% = 180`). The percent must be the **right** operand; `p% + x`
    errors because the base it applies to is ambiguous.
  - `x * p%` (either order) and `p% of x` → the fraction of `x`
    (`300 * 20% = 60`, `20% of 300 = 60`). `of` binds like `*` (precedence 20)
    and is recognised only when its left side is a percent (so "out of office"
    stays prose).
  - Both operands percent → `+`/`-`/`*`/`of` yield a percent
    (`10% + 5% = 15%`, `20% * 30% = 6%`, `20% of 50% = 10%`); `p% / n` scales a
    percent (`50% / 2 = 25%`).
  - `p%` against a quantity scales it (`20% of 10 km = 2 km`, `10 km + 20% =
12 km`).
- **Temperature is deferred, not silently dropped.** °C/°F/K convert by an
  _affine_ map (offset + scale), and adding two temperatures is ambiguous
  (absolute vs. delta), so they don't fit the scale-factor registry. Landing
  them needs an optional per-unit offset and affine special-casing in
  `operations.ts`. Documented in `registry/units.ts`.
- **Explicitly out of Phase 2:** currencies, dates, functions, and configurable
  decimal precision (quantities display at most 3 decimals; plain numbers keep
  Phase 1's 10-digit trim). (`1k`/`10K`/`1m` magnitude abbreviations were
  deferred here too, then added later — see "Magnitude abbreviations" below.)

### Resolved in Phase 3

- **Exchange rates are injected data, not ambient state.**
  `evaluateDocument(text, rates?)` takes an optional table; omitting it falls
  back to a static `DEFAULT_RATES`, and an injected table **replaces** the
  default wholesale (no merge) so tests are fully reproducible. The table threads
  through `evaluate`/`evaluateExpression` to the two operations that need it
  (cross-currency `±` and money conversion). This keeps the engine pure — no
  `Date.now()`, no network — and the editor's one-arg call unchanged.
- **Rate-table convention:** `rates[code]` = units of that currency per **one
  unit of a common reference** (the default uses USD = 1). Conversion A→B is
  `amount * rates[B] / rates[A]`, independent of which currency is the reference.
  `{ USD: 1, EUR: 2 }` reads "1 USD = 2 EUR".
- **Cross-currency `money ± money` converts to the LEFT operand's currency**
  (mirroring the "left unit wins" rule for quantities). A missing rate for either
  side is a `type-mismatch` error (reusing the existing code rather than minting
  `unknown-rate`, since the default table + injected tables make it an edge case).
  `money * money` is rejected; `money / money` cancels to a plain `number` ratio.
- **`money ± number` treats the bare number as the same currency**
  (`$400 + 20 = $420`, either operand order), the Numi/Soulver convenience. The
  same rule now applies to **quantities** (`2 km + 2 = 4 km`, `5 + 2 ft = 7 ft`):
  a bare number in `+`/`-` adopts the quantity's **display** unit, read in that
  unit and scaled to base by its factor before combining, then the result keeps
  the quantity's unit and dimension. _(Originally this was deliberately
  money-only — "you can't add 5 nothing to 10 km" — but in practice `2 km + 2`
  reads unambiguously as "add 2 km", the same intuition that makes `$400 + 20`
  work, so the asymmetry was more surprising than principled.)_ Note the number
  is read in the **display** unit, not the base: `1 km + 1` is `2 km`, not
  `1.001 km`. The "left unit wins" rule still holds for `quantity + quantity`;
  when only one side is a quantity, the result simply adopts that side's unit.
- **Money tokenization keeps the lexer dumb.** A new `currency` token kind
  classifies the glyphs `$`/`€`/`£` (the recognised set is _imported from the
  currency registry_, so adding `¥` is a pure data entry), exactly as `%` is a
  glyph. Currency _codes_ (`usd`) stay plain `identifier`s, resolved by the
  parser via the registry — the same path as units. Supported syntax: **prefix
  symbol** (`$50`) and **suffix code/alias** (`50 usd`, `50 dollars`); suffix
  symbols (`50$`) and prefix codes (`usd 50`) are intentionally not supported.
- **One currency per symbol** (`$`→USD, `€`→EUR, `£`→GBP). `pound`/`pounds` are
  **not** GBP aliases — they already name the `lb` mass unit, and a suffix
  resolves as a unit before a currency, so `5 pounds` stays a weight (`£5`/`5 gbp`
  for money). Same collision-avoidance as `inch` vs the `in` keyword.
- **Function-name resolution is the evaluator's job, not the parser's.** The
  parser emits a `call` node for **any** `identifier(` — it never consults the
  function registry — and the evaluator looks the name up, erroring with
  `unknown-function` on a miss. Consequence: `foo(3)` is an error (as required),
  and prose with a word directly before `(` may be misread as a call — an
  accepted trade-off, the call analogue of "looks like a calculation → error".
  Phase 3 functions operate on **plain numbers only** (quantity/money/percent →
  `type-mismatch`); teaching a function about other kinds is a local `impl` edit.
- **Constants (`pi`/`e`/`tau`) are a fallback, not reserved words.** Identifier
  resolution is **env first, then constants**, so a user's `pi = 3` shadows the
  constant on the lines below. A lone `pi` therefore evaluates (calculator
  behaviour), unlike a lone undefined word which stays prose.
- **Decimal precision: display rounding, no kernel (yet).** Money is a plain
  float; `format.ts` renders exactly 2 decimals, which absorbs float noise for
  the everyday sums a notes app sees (`$0.10 + $0.20 → $0.30`). A real decimal
  kernel is deferred until proven necessary and stays a `Value`-internal swap
  (no consumer change) — the encapsulation the union was designed for.
- **Money keeps its own currency, quantities keep base units.** Unlike
  `quantity` (stored in base meter/gram/second), `money.value` stays in its own
  `currency`, because conversion needs a specific pairwise rate rather than a
  scale to a universal base.

### Resolved in Phase 4

- **`now` is injected data, like exchange rates — never an ambient clock.** The
  2nd parameter of `evaluateDocument` evolved from `rates?` into a single options
  bag `evaluateDocument(text, ctx?: { rates?; now? })`. `now` (epoch ms) threads
  through an internal `EvalContext` to identifier resolution. The one impurity
  (`Date.now()`) lives only at the call site in `note-body-input.tsx`; the engine
  reads no clock (a test asserts `Date.now()` is never called). **When `now` is
  omitted, relative-date keywords don't resolve** — a lone `today` reads as prose
  (unknown identifier → no result), and `today` inside an expression errors. So
  the engine has _no_ default clock; absent injection, clock-words are just words.
  The Phase 3 money tests migrated from `evaluateDocument(t, RATES)` to
  `evaluateDocument(t, { rates: RATES })`.
- **Timezone: UTC.** `today`/`tomorrow`/`yesterday` are UTC calendar days
  (`now` floored to UTC midnight) and dates render via UTC getters, so results
  are reproducible regardless of where they run. Local-time display would need an
  injected offset — a future `ctx` field, deferred. (`new Date(epochMs)` and
  `Date.UTC(...)` are pure; only `Date.now()` / argless `new Date()` read a clock.)
- **Duration is a dedicated `{ ms }` Value, not a reused time-quantity.** Sub-day
  time units (`s`/`min`/`h`) stay time-dimension **quantities** (Phase 2 needs
  them for speeds like `m/s` and `1 hour in min`); `day`/`week` are new **duration
  units** producing `duration`s. The two stay consistent via one coercion: a pure
  time-quantity is accepted anywhere a duration is (in date/duration arithmetic
  it converts via its base seconds), so `today + 5 hours`, `today + 3 days`, and
  `3 days + 5 hours` all work. A dedicated value is required because durations
  format pluralised + compound (`3 days`, `1 day 12 hours`) — a `DisplayUnit`
  renders only the canonical singular (`3 day`). Two time-quantities with no
  date/duration partner stay a quantity (`5 h + 2 h = 7 h`, Phase 2 intact).
- **`month`/`year` are _average-length_ durations** (Gregorian: 365.2425 days/year,
  ÷12 per month). Originally deferred — a month isn't a fixed number of ms
  (Feb ≠ Jan) — but the deferral blocked the common conversion `1 month in days`,
  so they were added as approximations (a later, post-Phase-4 change). The
  trade-off: conversions like `1 month in days` (→ 30.437 days) and `1 year in
months` (→ 12 months) are exact-feeling, while _date_ math (`today + 1 month`)
  lands ~30.44 days on rather than the same date next month. _Calendar_-exact
  arithmetic still needs a calendar-component duration (`{ years; months; days; ms }`)
  and date-component math — that remains deferred (see "Designed-for, not built
  yet"). `1 month` is now a duration (renders "1 month"); `5 year plan` stays prose
  because the trailing word isn't a calculation. Documented in `registry/dates.ts`.
- **Duration conversions** (`in`/`to`/`as`) cross every time representation:
  duration→duration unit (`90 days in months`), time-quantity→duration unit
  (`48 hours in days`), and duration→time unit (`1 day in hours`, yielding a
  quantity). A converted (or literal) duration carries a `DurationDisplayUnit` so
  it renders in that single unit ("30.437 days", "1 month") instead of the
  compound breakdown; a _computed_ span (a sum, a date difference) has no display
  unit and stays compound — so `3 days + 4 days` is still "7 days", never
  auto-promoted. The conversion gate (`containsConvertible`) and the
  convertible-variable predicate both widened to include `duration`.
- **Explicit dates use `date(y, m, d)`, not a lexed ISO literal.** It reuses the
  Phase 3 `call` machinery (a `date` entry in the function registry returning a
  `datetime`), needs **no lexer change**, and sidesteps the trap where
  `2024-01-15` lexes as `2024 - 01 - 15` (subtraction). Month is 1-based (natural
  for users); construction is UTC via the pure `utcDate`. Richer natural-language
  dates (`next friday`, `2 weeks ago`) are deferred.
- **Datetime/duration formatting:** a datetime renders as a UTC calendar date,
  `Jan 15, 2024` (no time of day — Phase 4 is a date calculator, not a clock). A
  duration renders compound, largest-unit-first and pluralised (`3 days`,
  `1 day 12 hours`, `1 minute 30 seconds`), with **days as the largest unit** —
  weeks are deliberately not auto-promoted, so `3 days + 4 days` reads as
  `7 days`, not `1 week`. Sub-second noise is rounded away; a negative span leads
  with `-`.
- **Relative words are an env-first fallback, not reserved** — identical to
  constants. Resolution is env → constants → relative dates, so a user's
  `today = 5` shadows the keyword on the lines below. Consistent and never blocks
  a name a note happens to use.
- **The lexer stayed fully dumb — no new token kind.** Because explicit dates are
  `date(...)` calls (not ISO literals), nothing new needed lexing; `today`,
  `days`, and `date` are all ordinary `identifier`s, resolved downstream by the
  date registry / function registry — the same discipline as `km` and `usd`.

### Resolved in Phase 5

- **How scope/prose info reaches highlighting: inside the fold, reusing the
  engine's own resolution.** Spans are generated in `document.ts`'s per-line fold
  **before** `evaluate` mutates the env, so the scope predicate sees the env
  _above_ the line — "defined?" means **defined-above-this-line** (a name bound on
  line 5 is _not_ in scope on line 3), the correct reading, not defined-anywhere.
  The predicate is the evaluator's exported `resolveIdentifier` (env → constants →
  relative dates), so an `error` span is **exactly** an `unknown-identifier` at
  that line — the highlighter and evaluator can't drift. Prose-awareness needs no
  extra signal: a line whose `value` ends up `null` (blank, plain text, or a lone
  unknown word, via the existing `isLoneUndefinedReference`) emits no spans. The
  alternatives (post-processing flat `tokens` against the final `variables`
  snapshot, or walking the AST) were rejected — the first loses per-line scope
  (it'd see line 5's binding on line 3), the second re-implements resolution.
- **Role→colour mapping: a pure key lookup in the engine, colours resolved in the
  renderer.** `highlight/spans.ts` owns `roleColor(role): ThemeColor` returning a
  theme **key** (never a colour value), so the mapping is documented + unit-tested
  in Node while the component resolves `theme[key]` against the live light/dark
  scheme. `ThemeColor` is a **type-only** import, so the engine stays RN-free.
  Palette (reusing existing tokens for distinct, readable hues): number `text`,
  variable `link`, function `primary`, unit `success`, keyword `warning`,
  operator `textSecondary`, error `destructive`.
- **Overlay technique: transparent `TextInput` over a `Text` overlay** (not nested
  styled `<Text>` inside the input). Chosen after reading the SDK 57 / RN 0.86
  docs, which present `TextInput` as taking a string value and point rich
  formatting to an external overlay; nested editable rich text is unreliable
  cross-platform. The overlay is one parent `<Text>` of flat coloured spans
  (every gap + newline rendered) sharing the input's metrics, so it wraps
  identically. Caret: `selectionColor` (iOS), `cursorColor` (Android), web
  `caretColor` prop. See "Syntax highlighting" for the full validation + the IME
  marked-text caveat.
- **Highlighting runs on the keystroke path.** Incremental re-fold is sub-ms for
  notes-sized docs, so `session.update` runs synchronously in `onChangeText` and
  updates the overlay + gutter via local state — sibling views that never touch
  the `TextInput` value, so they can't fight the caret. The 400ms debounced
  SQLite save is untouched and independent. If profiling ever shows jank, the
  engine's purity makes moving it behind its own debounce a local change.
- **Incremental API: a stateful `NotebookSession`, not a `prev`-threading
  function.** `createNotebookSession(ctx).update(text)` memoizes internally and
  captures `ctx` once (so `now`/`rates` are stable across keystrokes — a new
  session per note is how the editor gets a fresh clock). The pure
  `evaluateDocument(text, ctx?)` is **unchanged** and shares the same `foldLine` /
  `assembleResult` primitives, so the two can't diverge; a `{ ...prev }` functional
  shape was rejected as clumsier for an editor that already owns per-note state.
- **Part B was worth shipping now.** Full recompute is already sub-ms, so this is
  not a measured bottleneck — but the line model was _designed_ for it
  ("snapshot/rollback"), it's pure and Node-testable, and the equivalence property
  (incremental === full) is exactly the kind of invariant worth locking down with
  tests before it's ever needed at scale. Wiring the editor to the session also
  fixed the latent `now: Date.now()`-per-keystroke clock drift for free.
- **Caret / selection / IME robustness.** The coloured layer is a sibling, never
  the input's `value`, so it cannot move the caret; selection works natively on
  the (transparent) input on top. Multi-line growth: the input is the flex child
  sizing the container, the overlay is absolute and re-flows with it, the gutter
  is absolute and non-interactive. Scrolling is the parent
  `KeyboardAwareScrollView`'s job (`scrollEnabled={false}` on the input), so the
  overlay scrolls in lock-step. IME: committed text always renders; mid-composition
  marked text is briefly invisible (transparent) — a documented caveat.

### Editor rendering architecture — block virtualization declined

> Scope note: this is about the **editor's rendering architecture**, tracked in
> the editor-performance roadmap `plan.md` (root). Its "Phase 3 / Phase 4" number
> the _rendering_ work and are unrelated to this file's engine "Phase 3 / Phase 4"
> (currencies / dates). Recorded here, in the canonical design doc, per `plan.md`'s
> own instruction, so it isn't reopened by accident.

- **The editor is one native `TextInput` with an engine-fed coloured overlay, and
  it stays that way for an Apple-Notes-class app.** The alternative — a
  **block-virtualized document** (the Notion model: each paragraph is its own
  small input, blocks virtualized like a list) — scales to 10k+ line documents
  but costs cross-block selection semantics (select-drag across blocks, one caret
  spanning the doc) and is a product rewrite, not an optimization. It is
  **explicitly declined** (`plan.md` Phase 4). Reopening it is a deliberate
  product decision — a different app — never a performance tweak.
- **Rationale: real notes don't reach the size that would justify it.** P99 notes
  here are a few hundred lines; block virtualization only earns its complexity
  past ~10k lines. The single-input architecture plus the shipped editor
  performance work (`plan.md` Phases 1 / 2 / 2.5) already keeps typing, structural
  edits, note-open, memory, and every full-document invalidation
  O(changed) / O(viewport) at real note sizes — the engine's incremental re-fold
  (`createNotebookSession`) is what feeds that at the language layer.
- **The one remaining ceiling is deferred, not declined.** The transparent input
  still lays out the whole document natively each keystroke — the only cost
  `plan.md` Phase 3 (native attributed text: colour the input's own glyphs and
  delete the overlay mirror) would remove. That is **deferred with a revisit
  trigger** (real notes routinely hitting ~2k+ lines), whereas block
  virtualization is declined outright. See `plan.md` for the full roadmap and both
  decisions.

### Magnitude abbreviations (`10k` / `2.5m` / `1b`)

- **A `k`/`m`/`b` suffix is part of the number _literal_, so it's the one bit of
  number syntax the lexer owns** — the same category as the decimal point, not a
  registry lookup. The scanner extends the number token over a trailing
  `k`/`m`/`b` (any case → ×10³/⁶/⁹) and `parseNumberLiteral` applies the
  multiplier when the parser reads the token's text. The token keeps the full
  slice (`"10k"`), so it highlights as a single `number`, and the multiplier
  flows everywhere a literal does — bare (`10k`), in arithmetic (`10k + 200`),
  through a currency prefix (`$10k`), and through variables. This is the lone
  exception to "the lexer never decides meaning": the suffix changes the
  literal's _value_, which only a no-space scan can capture, whereas units stay
  dumb identifiers as always.
- **Adjacency disambiguates the `m`/meter collision.** A suffix counts only when
  it's a _lone_ letter — not followed by another identifier char — so `10km`,
  `5kg`, and `10mm` stay `<number> <unit>` quantities while `10k`/`10m`/`1b` get
  the multiplier. Spacing then separates the two readings: `10m` is ten million,
  `10 m` is ten metres. This is the same "attach only directly around a number"
  rule that already governs `$50`/`2 km`.

### Comments (`#`)

- **A `#` comment is lexical structure the lexer owns, not meaning** — the same
  category as whitespace-skipping and the magnitude suffix, so it doesn't break
  the lexer-is-dumb rule. The scanner emits one `comment` token from `#` to
  end-of-line and stops; the token keeps the full slice (incl. `#`) so it
  highlights as a single span. Parse and eval **ignore** it — it carries no
  value — but it's preserved as a token purely for colouring.
- **Full-line vs. trailing is a parser distinction, decided by token position.**
  A line whose first token is a comment becomes a `comment` `Statement`
  (`# groceries`); a comment _after_ an expression is dropped from the tree and
  the line keeps its normal type. The mechanism is one rule: `atEnd()` treats a
  `comment` token like `eof`, so `2 + 2 # rent` parses as `2 + 2` (→ `4`) and
  `rent = 2000 # monthly` still binds `rent`. The full-line case is caught in
  `parseStatement` _before_ the end-of-line check so it isn't read as blank.
- **A comment is NOT prose.** Prose-awareness in `document.ts` drops spans from
  any null-valued line so plain text renders uncoloured — but a `comment`
  statement is the one null-valued line that _keeps_ its span, so a full-line
  comment still colours as a comment instead of vanishing into plain text. The
  gutter renderer needs no change: a comment has `value: null` / `display: null`
  like any other valueless line.
- **`comment` highlights as a muted hue** (`textSecondary`, shared with
  operators) via `roleColor`, added as a new `HighlightRole` and a
  `comment`-kind → `comment`-role entry in `ROLE_BY_KIND`.

### Line aggregates (`sum` / `average` / `prev`)

- **Aggregate words reference the values of the lines above — not new grammar.**
  `sum`/`total`, `average`/`avg`, and `prev`/`previous` lex as ordinary
  `identifier`s and resolve as the **last fallback** in `resolveIdentifier`
  (env → constants → relative dates → aggregates), exactly like constants and
  relative-date words. So a user's `sum = 5` shadows the keyword on the lines
  below (env resolves first), and the lexer, parser, and `Value` union are
  untouched — this is purely a resolution-time feature. `registry/aggregates.ts`
  owns the vocabulary (which word denotes which aggregate); `operations.ts` owns
  the reduction.
- **A "block" is the run of lines back to the last blank line.** The fold already
  threads an `Environment` top→bottom; it now _also_ carries the current block's
  prior line **values** in `EvalContext.block` — the same context that already
  carries `now`/`rates`, so aggregates arrive as injected data, never ambient
  state. `document.ts` rebuilds it per line via `nextBlock`: a **truly blank line
  resets** the running total (this is the block boundary — how Soulver separates
  sections); a **result-bearing line appends** its value; **comment, prose, and
  error lines contribute nothing but do NOT reset** (only a blank line does).
  "Result-bearing" is the no-special-case rule — any line with a non-null,
  non-error value, _including an assignment_ (the value its gutter shows is what
  the block sees) — so nothing in the fold needs to know what an aggregate is.
- **Summing reuses `operations.ts` `+`.** `aggregateValue` folds the block with
  `applyBinary("+")` (and `average` divides by the count with `/`), so a quantity
  block sums like a chain of `+`, a bare number joins a quantity block via the
  same "adopt the unit" rule, and an **incompatible block (a length and a mass, a
  quantity and money) yields the very `type-mismatch` a manual `+` would** — no
  special casing, no new error code. `prev`/`previous` is simply the last value.
- **An empty block → the word doesn't resolve, so the line stays prose.**
  `aggregateValue` returns `undefined` for an empty block, so a lone `sum` with
  nothing above (or right after a blank line) reads as prose — no result, no error
  — mirroring how a lone `today` reads when no clock is injected. (Inside a larger
  expression, `sum + 1`, an unresolved `sum` still errors, exactly like `foo + 1`:
  the "looks like a calculation → error" rule, not the lone-word prose rule.)
- **Incremental stays sound.** `createNotebookSession` snapshots the block
  accumulator alongside the env snapshot below each line (`CacheEntry.blockAfter`).
  Because identical source above ⇒ identical env _and_ identical block above, the
  unchanged-prefix reuse is unchanged; the fold simply resumes the running total
  at the first changed line. The invariant — incremental output is byte-for-byte a
  fresh `evaluateDocument` — still holds and the incremental tests are extended to
  cover it (a value-dependent edit above a textually-identical aggregate, a moved
  block boundary, and the randomised battery with aggregate + blank lines in the
  pool). `evaluateDocument`'s signature is unchanged: aggregates come from the
  fold's own accumulated values, not a new parameter.
- **Highlight:** aggregate words follow the relative-date-keyword precedent and
  take the `keyword` role (added to the `isKeyword || isRelativeDateWord` check in
  `spans.ts`, which wins over the reference check below it), so a resolving `sum`
  colours as a keyword; an empty-block `sum` is prose and emits no spans via the
  existing null-value gate.

### Cyrillic (Russian) aliases

- **Aliases are additive, case-insensitive data — mostly pure registry edits.**
  Every user-typed token gained Russian spellings alongside the English ones:
  units (`км`/`метр`/`кг`/`мин`/`час`…), conversion keywords (`в`/`на` for
  `in`/`to`/`as`), the percent-`of` word (`от`), aggregates (`сумма`/`итого`/
  `среднее`/`пред`…), relative-date words (`сегодня`/`завтра`/`вчера`/`сейчас`),
  duration units (`день`/`дня`/`дней`, `неделя`/`недели`…), functions
  (`округлить`/`корень`/`модуль`/`минимум`/`максимум`/`дата`), and **currencies**
  (`доллар`/`рубль`/`тенге`/`лира`/`юань`… with declensions, plus abbreviations
  `тг`/`руб` and slang `баксы`). Every registry now
  keys on a **lowercased** name/alias and lowercases the lookup, so resolution is
  case-insensitive (matching the currency registry, which already did this). The
  canonical `name`/`code` still drives display, so output stays English/glyph
  (`2 КМ` → `2 km`, `5000 тенге` → `₸5,000.00`).
- **Currency aliases are language data, orthogonal to rates.** A Russian spelling
  only resolves to an existing ISO `code` (`тенге` → `KZT`); the injected rate
  table is keyed by that code, so adding spellings never touches the rates layer
  or the API — `1000 тенге в доллары` converts via the same `KZT` rate `1000 kzt`
  uses. The one carried-over collision: `фунт`/`фунтов` stay the `lb` mass unit
  (units resolve before currencies), the exact mirror of English `pound`/`pounds`
  — GBP is `£5`/`5 gbp`. `SEK` alone takes `крона`/`крон` (it already owns the
  English `krona`); the other krone/krona currencies aren't in the set, so the
  word is unambiguous here. **Kazakh spelling is out of scope** (`теңге` with `ң`):
  the lexer's identifier range is Russian `а–я` only, so Kazakh-specific letters
  don't lex — a deliberate, documented boundary, not a bug.
- **The lexer learned Cyrillic letters — the one unavoidable scanner change.**
  `isIdentifierStart`/`isIdentifierPart` now accept `а–я` / `А–Я` / `ё` / `Ё`, so
  Russian words lex as ordinary `identifier`s (the lexer stays dumb about what
  they _mean_). This is also what makes magnitude suffixes attach correctly in
  Cyrillic: because `м` in `10мм`/`10км`/`10мин` is now followed by an identifier
  char, the existing "lone-letter" guard already refuses to treat it as a suffix.
- **Magnitude suffixes `к`/`м`/`б` (×10³/⁶/⁹) reuse the existing adjacency rule.**
  They're aliases of `k`/`m`/`b` in `MAGNITUDE_SUFFIX`, so a single letter directly
  after the digits with no following identifier char scales the literal: `10м` is
  ten million, but `10 м` (spaced) and `10мм` (two letters) are a metre/mm
  quantity — exactly the `10m` vs `10 m` rule from the Latin suffixes. Only `м`
  truly collides with a unit (metre); `к`/`б` name no unit, so a spaced `10 к`
  simply degrades to prose. This is the documented disambiguation the request
  asked for.
- **Spelled-out magnitude words (`косарь` = 1000, `лям` = 1 000 000, with their
  declensions) attach in the parser, not the scanner.** A multi-letter word is
  indistinguishable from a unit
  at lex time and is normally written with a space (`5 косарей`), neither of which
  the lexical-suffix mechanism handles. So they live in a sibling `MAGNITUDE_WORDS`
  table in `lexer.ts` (the data's natural home) and the parser folds
  `<number> <magnitude-word>` into a scaled `numberLiteral` — the same adjacency it
  already uses for `<number> <unit>`. No new AST node, `Value` kind, or evaluator
  branch; the word's token highlights as a `unit` (it scales the number, like a
  unit attaches to it). This is the one parser-side addition.
- **The two name collisions resolve by context, not by avoidance.**
  - `мин` is both the minute **unit** and the `min` **function** alias. They never
    clash because the parser reads `10 мин` as a quantity (`<number> <unit>`) and
    `мин(…)` as a call (`identifier(`) — different syntactic contexts, different
    registries. `минимум`/`максимум` are the unambiguous spelled-out forms.
  - `в`/`на`/`от` are common Russian words, but — like English `in`/`to`/`of` —
    they only steer parsing inside their guarded context (left side already a
    convertible value or a percent), so prose like "позвонить в банк" or
    "письмо от друга" still degrades to plain text with no spurious result.
- **`PERCENT_OF_KEYWORD` became a set.** It was a single string `"of"`; it's now
  `PERCENT_OF_KEYWORDS` (`of`/`от`) with an `isPercentOfKeyword` predicate, so the
  parser checks membership instead of equality — the percent analogue of the
  conversion-keyword set.

### Word operators (`8 times 9`)

- **A spelled-out operator is a reserved word the parser maps to a symbol — not a
  new operator.** `times`/`plus`/`minus`/`over` lex as ordinary `identifier`s (the
  lexer stays dumb), and `parseExpression`'s infix loop looks each up via
  `wordOperator` in `registry/keywords.ts`, then handles it through the **same**
  `INFIX` entry as `*`/`+`/`-`/`/` — identical precedence, associativity, and
  `operations.ts` semantics. So `2 plus 3 times 4` is `14`, word and punctuation
  forms mix freely (`2 + 3 times 4`), and no AST node, `Value` kind, or evaluator
  branch is added. There is deliberately no word for `^`.
- **Prose safety is the Pratt loop's own behaviour, not an extra guard.** A word
  operator only binds when a real expression sits on each side: the recursive call
  parses a right operand and, finding none, throws — degrading the whole line to
  text. So "rang 8 times" stays prose (no right operand), exactly the
  "looks-like-a-calculation → compute, else prose" discipline used everywhere else.
  No left-operand type check is needed; structure alone disambiguates.
- **Highlight:** a word operator takes the `operator` role (checked in `spans.ts`
  before the reference fallback), so "times" colours like `*` rather than as an
  undefined `variable`/`error`.
- **Deferred:** multi-word forms (`divided by`, `multiplied by`) need two-token
  lookahead, and Russian operators are naturally two words (`умножить на`); only
  the unambiguous single-word cases ship here.

### No-paren function calls (`sqrt 16`)

- **A function name directly before a numeric operand is a call — the parser's
  one place that consults the function registry.** `sqrt 16` parses to the same
  `call` node as `sqrt(16)`; no new AST node, `Value` kind, or evaluator branch.
  Unlike the paren form (which commits to a `call` for _any_ `identifier(` and
  lets the evaluator resolve the name), the bare form _must_ gate on the registry:
  the function name is the leading token, so without that check any `<word>
<word>` would read as a call. Two guards in `parsePrefix` keep it prose-safe,
  mirroring the `<number> <unit>` adjacency rule:
  1. The name must be a registered function that **accepts one argument**
     (`acceptsBareCall` in `registry/functions.ts` — arity admits 1). This
     excludes the multi-arg-only `date(y, m, d)`, so "date 2024" stays prose
     instead of degrading to an arity error.
  2. The next token must **begin a numeric operand** — a `number` or a `currency`
     glyph, never a bare identifier. So "round trip", "min wage", "max effort"
     stay text. A `(` directly after the name is already the ordinary paren path.
- **A sign-led argument still needs parens.** A leading `-`/`+` is excluded from
  the operand gate because it is ambiguous with binary subtraction/addition (a
  variable could shadow the function name, making `round - 5` a real
  subtraction). So `abs -5` reads as `abs - 5`; the negative case is `abs(-5)`.
- **Application binds like a prefix operator (`PREFIX_BP`)** — looser than `^`,
  tighter than `+ - * /`, exactly matching unary `-`. So `sqrt 16 + 9` is
  `(sqrt 16) + 9 = 13` while `sqrt 16 ^ 2` is `sqrt(16 ^ 2)`, the same shape as
  `-3^2`. A single argument is parsed; multiple args still use `f(a, b)`.
- **Highlight:** the bare-call name takes the `function` role via the _same_
  `acceptsBareCall` + numeric-follower gate (`spans.ts`), so colours never drift
  from parsing. This is what lets `min 5` (the function) and `10 min` (the minute
  unit) — and `sqrt` standing alone vs. before a number — colour correctly by
  position, the call analogue of the existing `min(` vs `10 min` distinction.

### Still open

- **Implicit multiplication:** `2(3)` juxtaposition. (`2 km`/`$50` adjacency is
  solved: the parser attaches a unit/currency only directly around a number.)
- **Assignment vs. equality:** `=` is assignment only; `==` / natural-language
  comparisons are unconsidered.
- **Multi-currency-per-symbol** (CAD/AUD also use `$`) — needs prefix-symbol
  disambiguation; for now a shared glyph maps to one canonical currency.
- **Converting a duration to a unit** (`3 days in hours`) — `in`/`to`/`as`
  convert quantities and money, not durations; for now such a line degrades to
  prose. Supporting it means coercing a duration to a time-quantity in
  `applyConversion`.

---

## Roadmap

1. **Phase 1 — skeleton + arithmetic. ✅ shipped.** Full pipeline,
   `number`/`error` only, gutter renderer, Vitest. Hits the example behaviors.
2. **Phase 2 — units & percentages. ✅ shipped.** `quantity`/`percent` values,
   unit + keyword registries, dimensional `operations`, conversion keywords, `%`
   and `of`. Temperature deferred (offset-based). See Decisions above.
3. **Phase 3 — currencies & functions. ✅ shipped.** `money` value + injected
   exchange rates, currency/function/constant registries, `call` AST node.
   Decimal precision handled by display rounding (no kernel yet). See Decisions.
4. **Phase 4 — dates, durations & relative dates. ✅ shipped.**
   `datetime`/`duration` values, `registry/dates.ts` (relative-date keywords
   resolved against an injected `now`, duration units, `utcDate`), `date(y, m, d)`
   via the function registry, date/duration arithmetic, the options-bag
   `evaluateDocument(text, { rates?, now? })`. UTC; months/years deferred. See
   Decisions.
5. **Phase 5 — inline highlighting & incremental recompute. ✅ shipped.**
   Scope/prose-aware span generation in the fold, `roleColor` mapping, a
   transparent-`TextInput`-over-`Text`-overlay renderer (validated against the
   SDK 57 / RN 0.86 docs), and `createNotebookSession` re-folding from the first
   changed line (byte-for-byte identical to a full fold, randomised-tested). No
   change to the core, `evaluateDocument`'s signature, or the schema. See Decisions.
6. **Later — AI-assisted calculations.** A function/registry entry that calls
   out; rates/answers injected as data so the core stays pure.

```

```
