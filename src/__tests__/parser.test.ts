import { describe, expect, it } from "vitest";

import { tokenize } from "../lexer/lexer.js";
import { parse } from "../parser/parser.js";

const parseLine = (src: string) => parse(tokenize(src), src);

describe("parse", () => {
  it("returns empty for a blank line", () => {
    expect(parseLine("")).toEqual({ type: "empty" });
  });

  it("degrades prose to a text statement", () => {
    expect(parseLine("hello world")).toEqual({ type: "text", raw: "hello world" });
  });

  it("parses an assignment", () => {
    const stmt = parseLine("x = 50");
    expect(stmt).toMatchObject({
      type: "assignment",
      name: "x",
      expr: { type: "numberLiteral", value: 50 },
    });
  });

  it("respects operator precedence (* binds before +)", () => {
    expect(parseLine("1 + 2 * 3")).toMatchObject({
      type: "expression",
      expr: { type: "binary", op: "+", right: { type: "binary", op: "*" } },
    });
  });

  it("treats ^ as right-associative", () => {
    // 2 ^ 3 ^ 2  ===  2 ^ (3 ^ 2)
    expect(parseLine("2 ^ 3 ^ 2")).toMatchObject({
      type: "expression",
      expr: { type: "binary", op: "^", right: { type: "binary", op: "^" } },
    });
  });

  it("binds unary minus looser than ^ ( -3^2 === -(3^2) )", () => {
    expect(parseLine("-3 ^ 2")).toMatchObject({
      type: "expression",
      expr: { type: "unary", op: "-", operand: { type: "binary", op: "^" } },
    });
  });

  it("degrades a malformed expression to text", () => {
    expect(parseLine("5 +")).toEqual({ type: "text", raw: "5 +" });
  });

  it("recognises `<number> <unit>` as a quantity", () => {
    expect(parseLine("10 km")).toMatchObject({
      type: "expression",
      expr: { type: "quantity", unit: "km", value: { type: "numberLiteral", value: 10 } },
    });
  });

  it("does not treat an unknown trailing word as a unit", () => {
    // `apples` isn't registered, so this is prose, not a quantity.
    expect(parseLine("5 apples")).toEqual({ type: "text", raw: "5 apples" });
  });

  it("parses a conversion below + - (the whole sum converts)", () => {
    expect(parseLine("1 km + 5 m in mi")).toMatchObject({
      type: "expression",
      expr: { type: "conversion", target: "mi", expr: { type: "binary", op: "+" } },
    });
  });

  it("parses a postfix percent and binds it tighter than +", () => {
    expect(parseLine("50 + 20%")).toMatchObject({
      type: "expression",
      expr: { type: "binary", op: "+", right: { type: "percent", value: { type: "numberLiteral", value: 20 } } },
    });
  });

  it("parses `of` only when the left side is a percent", () => {
    expect(parseLine("20% of 300")).toMatchObject({
      type: "expression",
      expr: { type: "binary", op: "of", left: { type: "percent" } },
    });
    // Prose keeps `of` inert → degrades to text.
    expect(parseLine("out of office")).toEqual({ type: "text", raw: "out of office" });
  });

  it("recognises a prefix-symbol and a suffix-code money literal", () => {
    expect(parseLine("$50")).toMatchObject({
      type: "expression",
      expr: { type: "money", currency: "$", value: { type: "numberLiteral", value: 50 } },
    });
    expect(parseLine("50 usd")).toMatchObject({
      type: "expression",
      expr: { type: "money", currency: "usd", value: { type: "numberLiteral", value: 50 } },
    });
  });

  it("parses currency conversion (money on the left, currency target)", () => {
    expect(parseLine("100 usd in eur")).toMatchObject({
      type: "expression",
      expr: { type: "conversion", target: "eur", expr: { type: "money", currency: "usd" } },
    });
  });

  it("emits a call node for any identifier followed by `(`", () => {
    expect(parseLine("min(3, 9, 2)")).toMatchObject({
      type: "expression",
      expr: { type: "call", name: "min", args: [{ value: 3 }, { value: 9 }, { value: 2 }] },
    });
    // The parser does NOT check the registry — unknown names are still calls.
    expect(parseLine("foo(3)")).toMatchObject({ type: "expression", expr: { type: "call", name: "foo" } });
  });

  it("leaves prose like `talk to bob` as text (no convertible value on the left)", () => {
    expect(parseLine("talk to bob")).toEqual({ type: "text", raw: "talk to bob" });
  });

  it("parses a prose label followed by a value as a labeled expression", () => {
    expect(parseLine("flowers 4k")).toMatchObject({
      type: "labeledExpression",
      expr: { type: "numberLiteral", value: 4000 },
    });
  });

  it("parses a prose label followed by a full calculation", () => {
    expect(parseLine("flowers 4k + 200")).toMatchObject({
      type: "labeledExpression",
      expr: { type: "binary", op: "+", left: { value: 4000 }, right: { value: 200 } },
    });
  });

  it("keeps the label out of the expression span (the calc starts after it)", () => {
    // "4k" begins at index 8 in "flowers 4k", so only [8, …) is the calculation.
    expect(parseLine("flowers 4k")).toMatchObject({
      type: "labeledExpression",
      expr: { span: { start: 8 } },
    });
  });

  it("requires a number in the tail — a label with only a trailing word stays prose", () => {
    expect(parseLine("note to self")).toEqual({ type: "text", raw: "note to self" });
    expect(parseLine("call me back")).toEqual({ type: "text", raw: "call me back" });
  });

  it("parses a full-line comment as a comment statement (no value)", () => {
    expect(parseLine("# groceries below")).toMatchObject({ type: "comment", text: "# groceries below" });
    // A bare `#` is still a comment, not prose or a blank line.
    expect(parseLine("#")).toMatchObject({ type: "comment", text: "#" });
  });

  it("ignores a trailing comment, keeping the line's normal statement type", () => {
    // The expression before `#` parses as if the comment weren't there.
    expect(parseLine("2 + 2   # rent")).toMatchObject({
      type: "expression",
      expr: { type: "binary", op: "+", left: { value: 2 }, right: { value: 2 } },
    });
    // Same for an assignment with a trailing comment.
    expect(parseLine("rent = 2000 # monthly")).toMatchObject({
      type: "assignment",
      name: "rent",
      expr: { type: "numberLiteral", value: 2000 },
    });
  });
});
