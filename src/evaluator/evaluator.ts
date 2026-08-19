import {
  aggregateValue,
  applyBinary,
  applyCall,
  applyConversion,
  applyUnary,
  makeDuration,
  makeMoney,
  makePercent,
  makeQuantity,
} from "./operations.js";
import type { Environment } from "./environment.js";
import type { Expression, Statement } from "../parser/ast.js";
import { lookupAggregateWord } from "../registry/aggregates.js";
import { lookupConstant } from "../registry/constants.js";
import type { ExchangeRates } from "../registry/currencies.js";
import { lookupRelativeDate } from "../registry/dates.js";
import { datetimeValue, errorValue, numberValue, type Value } from "../values/value.js";

/**
 * The injected data the evaluator threads top→bottom — never ambient state, so
 * the engine stays pure and deterministic. `rates` feed the money operations
 * (cross-currency arithmetic, `in`/`to` conversion); `now` (epoch ms, UTC) is
 * the clock relative-date literals resolve against. `now` is `undefined` when no
 * clock is injected, which makes `today`/`now`/… behave as plain words rather
 * than reading a system clock. See DESIGN → Phase 4 decisions.
 */
export interface EvalContext {
  rates: ExchangeRates;
  now: number | undefined;
  /**
   * The result-bearing values of the lines above the current one in the current
   * block (the run back to the last blank line), oldest first. Aggregate words
   * (`sum`/`average`/`prev`) resolve against it. Empty at the top of each block;
   * the document fold rebuilds it per line, so — exactly like `now`/`rates` — it
   * reaches the evaluator as injected data, never as ambient state.
   */
  block: Value[];
}

/**
 * Evaluates a statement against the environment, mutating it on assignment.
 * Returns `null` for statements that carry no value (empty / text lines). The
 * injected `ctx` carries the exchange rates and the clock; operations that don't
 * need them ignore them.
 */
export function evaluate(statement: Statement, env: Environment, ctx: EvalContext): Value | null {
  switch (statement.type) {
    case "empty":
    case "text":
    case "comment":
      return null;
    case "assignment": {
      const value = evaluateExpression(statement.expr, env, ctx);
      env.set(statement.name, value);
      return value;
    }
    case "expression":
    case "labeledExpression":
      // A labeled line ("flowers 4k") evaluates its trailing calculation exactly
      // like a bare expression — the leading prose label carries no meaning to the
      // evaluator; it only affects rendering (see document.ts / highlight).
      return evaluateExpression(statement.expr, env, ctx);
  }
}

/**
 * Resolves an identifier to its value, or `undefined` if the name is defined
 * nowhere in this scope. Resolution order is **env → constants → relative
 * dates → aggregates**: a user's `pi = 3`, `today = 5`, or `sum = 5` shadows the
 * built-in on the lines below it, keeping constants, date keywords, and aggregate
 * words as fallbacks rather than reserved words.
 *
 * This is the single source of truth for "is this name in scope?", shared by the
 * evaluator (which turns a miss into an `unknown-identifier` error) and the
 * highlighter (which turns a miss into the `error` role). Because both consult
 * the same predicate against the **env above the current line**, an identifier
 * colored `error` is exactly one the engine would flag — they never drift.
 */
export function resolveIdentifier(name: string, env: Environment, ctx: EvalContext): Value | undefined {
  const value = env.get(name);
  if (value) return value;
  const constant = lookupConstant(name);
  if (constant !== undefined) return numberValue(constant);
  const epoch = lookupRelativeDate(name, ctx.now);
  if (epoch !== undefined) return datetimeValue(epoch);
  // Aggregate words (`sum`/`average`/`prev`) are the last fallback, resolving
  // against the current block's accumulated values. An empty block (no values
  // above) yields `undefined`, so a lone aggregate word stays prose.
  const aggregate = lookupAggregateWord(name);
  if (aggregate !== undefined) return aggregateValue(aggregate, ctx.block, ctx.rates);
  return undefined;
}

export function evaluateExpression(expr: Expression, env: Environment, ctx: EvalContext): Value {
  switch (expr.type) {
    case "numberLiteral":
      return numberValue(expr.value);
    case "identifier": {
      const resolved = resolveIdentifier(expr.name, env, ctx);
      return resolved ?? errorValue("unknown-identifier", `'${expr.name}' is not defined`);
    }
    case "unary":
      return applyUnary(expr.op, evaluateExpression(expr.operand, env, ctx));
    case "binary":
      return applyBinary(
        expr.op,
        evaluateExpression(expr.left, env, ctx),
        evaluateExpression(expr.right, env, ctx),
        ctx.rates,
      );
    case "grouping":
      return evaluateExpression(expr.expr, env, ctx);
    case "quantity":
      return makeQuantity(evaluateExpression(expr.value, env, ctx), expr.unit);
    case "conversion":
      return applyConversion(evaluateExpression(expr.expr, env, ctx), expr.target, ctx.rates);
    case "percent":
      return makePercent(evaluateExpression(expr.value, env, ctx));
    case "money":
      return makeMoney(evaluateExpression(expr.value, env, ctx), expr.currency);
    case "duration":
      return makeDuration(evaluateExpression(expr.value, env, ctx), expr.unit);
    case "call":
      return applyCall(
        expr.name,
        expr.args.map((arg) => evaluateExpression(arg, env, ctx)),
      );
  }
}
