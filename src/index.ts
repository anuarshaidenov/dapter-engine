/**
 * The engine's public surface. A host depends only on what's exported here;
 * everything else under `src/` is internal and free to change between versions.
 * See docs/DESIGN.md for the architecture.
 */
export { evaluateDocument, createNotebookSession } from "./document/document.js";

// The options bag for evaluateDocument (injected exchange rates + current time),
// exported so callers and tests can build it with full type-safety.
export type { EvaluationContext, NotebookSession } from "./document/document.js";

// The pure role → theme-token-key mapping for inline highlighting. The renderer
// resolves the returned key against its own live light/dark theme; the engine
// never knows an actual colour value.
export { roleColor } from "./highlight/spans.js";
export type { ThemeColor } from "./highlight/spans.js";

export type {
  FormattedValue,
  HighlightRole,
  HighlightSpan,
  LineResult,
  NotebookError,
  NotebookResult,
} from "./types.js";

export type { Value } from "./values/value.js";

// Currency exchange rates are injected into evaluateDocument, never bundled; the
// type is exported so callers (and tests) can build a table with full
// type-safety.
export type { ExchangeRates } from "./registry/currencies.js";
