import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";

const gutter = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);
const one = (text: string) => gutter(text)[0];

describe("functions — acceptance criteria", () => {
  it("rounds to the nearest integer", () => {
    expect(one("round(3.7)")).toBe("4");
  });

  it("takes a square root", () => {
    expect(one("sqrt(16)")).toBe("4");
  });

  it("takes an absolute value", () => {
    expect(one("abs(-5)")).toBe("5");
  });

  it("returns the minimum of its arguments", () => {
    expect(one("min(3, 9, 2)")).toBe("2");
  });

  it("returns the maximum of its arguments", () => {
    expect(one("max(3, 9, 2)")).toBe("9");
  });

  it("errors on an unknown function", () => {
    const result = evaluateDocument("foo(3)");
    expect(result.lines[0].value).toMatchObject({ kind: "error", code: "unknown-function" });
    expect(result.errors[0]).toMatchObject({ line: 0, code: "unknown-function" });
  });
});

describe("functions — composition & arity", () => {
  it("evaluates argument expressions", () => {
    expect(one("sqrt(9 + 7)")).toBe("4");
    expect(one("round(3.2)")).toBe("3");
  });

  it("nests calls", () => {
    expect(one("round(sqrt(16) + 0.4)")).toBe("4");
    expect(one("max(min(8, 3), 2)")).toBe("3");
  });

  it("accepts a single variadic argument", () => {
    expect(one("min(5)")).toBe("5");
  });

  it("works in assignments and references", () => {
    expect(gutter("x = max(1, 2)\nx + 1")).toEqual(["2", "3"]);
  });

  it("errors when given the wrong number of arguments", () => {
    expect(evaluateDocument("round(1, 2)").lines[0].value).toMatchObject({ code: "type-mismatch" });
  });

  it("rejects non-number arguments (Phase 3 is numbers-only)", () => {
    expect(evaluateDocument("sqrt(10 km)").lines[0].value).toMatchObject({ code: "type-mismatch" });
  });

  it("surfaces an unknown function used inside a larger expression", () => {
    expect(evaluateDocument("1 + foo(2)").lines[0].value).toMatchObject({ code: "unknown-function" });
  });
});

describe("functions — no-paren call sugar (sqrt 16)", () => {
  it("calls a unary function without parentheses", () => {
    expect(one("sqrt 16")).toBe("4");
    expect(one("round 3.7")).toBe("4");
    expect(one("abs 5")).toBe("5");
  });

  it("requires parens for a sign-led argument (a leading `-`/`+` is binary)", () => {
    // The bare argument must be a numeric literal; `abs -5` reads as `abs - 5`
    // (subtraction), so the negative case still needs parens.
    expect(one("abs(-5)")).toBe("5");
    expect(evaluateDocument("abs -5").lines[0].value).toMatchObject({ code: "unknown-identifier" });
  });

  it("matches the parenthesised form exactly", () => {
    expect(one("sqrt 16")).toBe(one("sqrt(16)"));
    expect(one("round 3.2")).toBe(one("round(3.2)"));
  });

  it("works with a single variadic argument", () => {
    expect(one("min 5")).toBe("5");
    expect(one("max 9")).toBe("9");
  });

  it("resolves the russian aliases too", () => {
    expect(one("корень 16")).toBe("4");
  });

  it("binds like a prefix operator — looser than `^`, tighter than `+ - * /`", () => {
    expect(one("sqrt 16 + 9")).toBe("13"); // (sqrt 16) + 9
    expect(one("sqrt 16 * 2")).toBe("8"); // (sqrt 16) * 2
    expect(one("sqrt 16 ^ 2")).toBe("16"); // sqrt(16 ^ 2), matching unary `-3^2`
  });

  it("composes inside larger expressions and assignments", () => {
    expect(one("2 + sqrt 16")).toBe("6");
    expect(gutter("x = sqrt 81\nx + 1")).toEqual(["9", "10"]);
  });

  it("keeps prose with a function-like word as text (no parse, empty gutter)", () => {
    // The argument must START a numeric operand; a bare word never triggers it.
    expect(gutter("round trip to the airport")).toEqual([null]);
    expect(gutter("min wage discussion")).toEqual([null]);
    expect(gutter("max effort")).toEqual([null]);
  });

  it("does not sugar a function that requires several arguments", () => {
    // `date` needs (y, m, d), so "date 2024" is never a date() call and never an
    // error. With labels it reads as a labeled line — prose "date" + the value
    // 2024 — the same class as "chapter 5" (see document.test.ts).
    expect(gutter("date 2024")).toEqual(["2,024"]);
    expect(evaluateDocument("date 2024").lines[0].ast.type).toBe("labeledExpression");
    expect(evaluateDocument("date 2024").errors).toEqual([]);
  });

  it("rejects a non-number bare argument the same as the paren form", () => {
    expect(evaluateDocument("sqrt 16 km").lines[0].value).toMatchObject({ code: "type-mismatch" });
  });
});

describe("constants", () => {
  it("resolves pi, e, and tau", () => {
    expect(one("pi")).toBe("3.1415926536");
    expect(one("2 * pi")).toBe("6.2831853072");
    expect(one("tau")).toBe("6.2831853072");
  });

  it("lets a user variable shadow a constant on the lines below it", () => {
    expect(gutter("pi = 3\npi * 2")).toEqual(["3", "6"]);
  });
});
