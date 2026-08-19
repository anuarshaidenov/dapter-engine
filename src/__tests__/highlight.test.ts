import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";

// Collects the highlight role for each token by its source slice, per line.
const roles = (text: string) => {
  const result = evaluateDocument(text);
  return result.tokens.map((span) => ({
    text: result.lines[span.line].source.slice(span.start, span.end),
    role: span.role,
  }));
};

describe("highlightSpans", () => {
  it("marks unit tokens `unit` and conversion keywords `keyword`", () => {
    expect(roles("100 km in mi")).toEqual([
      { text: "100", role: "number" },
      { text: "km", role: "unit" },
      { text: "in", role: "keyword" },
      { text: "mi", role: "unit" },
    ]);
  });

  it("marks `of` as a keyword and `%` as an operator", () => {
    expect(roles("20% of 300")).toEqual([
      { text: "20", role: "number" },
      { text: "%", role: "operator" },
      { text: "of", role: "keyword" },
      { text: "300", role: "number" },
    ]);
  });

  it("marks an assignment target `variable` and an undefined reference `error`", () => {
    // `total` is a definition site (directly before `=`), so it's a variable even
    // though nothing defines it yet; `price` is an *undefined* reference → error.
    expect(roles("total = price")).toEqual([
      { text: "total", role: "variable" },
      { text: "=", role: "operator" },
      { text: "price", role: "error" },
    ]);
  });

  it("is scope-aware: a reference defined above is `variable`, an unknown one `error`", () => {
    expect(roles("price = 10\ntotal = price + tax")).toEqual([
      { text: "price", role: "variable" },
      { text: "=", role: "operator" },
      { text: "10", role: "number" },
      { text: "total", role: "variable" },
      { text: "=", role: "operator" },
      { text: "price", role: "variable" }, // defined on line 1 → in scope
      { text: "+", role: "operator" },
      { text: "tax", role: "error" }, // never defined → undefined reference
    ]);
  });

  it("only sees names defined ABOVE the line, not below", () => {
    // `x` is referenced on line 1 but defined on line 2, so the reference is an
    // undefined one at that point (the env is threaded strictly top→bottom).
    expect(roles("y = x\nx = 1")).toEqual([
      { text: "y", role: "variable" },
      { text: "=", role: "operator" },
      { text: "x", role: "error" },
      { text: "x", role: "variable" },
      { text: "=", role: "operator" },
      { text: "1", role: "number" },
    ]);
  });

  it("treats constants and resolved relative-date words as non-errors", () => {
    expect(roles("pi * 2")).toEqual([
      { text: "pi", role: "variable" }, // a constant resolves → not an error
      { text: "*", role: "operator" },
      { text: "2", role: "number" },
    ]);
  });

  it("emits no spans for prose lines, so they render as plain text", () => {
    // Blank, unparseable prose, and a lone unknown word all carry no value, so
    // the highlighter emits nothing and they render plain.
    expect(roles("note to self")).toEqual([]);
    expect(roles("talk to bob")).toEqual([]);
    expect(roles("lorem")).toEqual([]);
    expect(roles("")).toEqual([]);
  });

  it("colours the number but not a transparent label word after it", () => {
    // "5 apples" now reads as the bare number 5 with "apples" a plain label —
    // the label word is stripped before highlighting, so it gets no span (renders
    // as ordinary prose, never a red undefined reference).
    expect(roles("5 apples")).toEqual([{ text: "5", role: "number" }]);
    expect(roles("3 apples + 2 oranges")).toEqual([
      { text: "3", role: "number" },
      { text: "+", role: "operator" },
      { text: "2", role: "number" },
    ]);
  });

  it("colours only the calculation of a labeled line, leaving the prose label plain", () => {
    // "flowers" is a prose label → no span (renders as plain text, not a red
    // undefined reference); only the trailing calculation carries roles.
    expect(roles("flowers 4k + 200")).toEqual([
      { text: "4k", role: "number" },
      { text: "+", role: "operator" },
      { text: "200", role: "number" },
    ]);
    expect(roles("coffee $5")).toEqual([
      { text: "$", role: "unit" },
      { text: "5", role: "number" },
    ]);
  });

  it("marks currency glyphs and codes as `unit`", () => {
    expect(roles("100 usd in eur")).toEqual([
      { text: "100", role: "number" },
      { text: "usd", role: "unit" },
      { text: "in", role: "keyword" },
      { text: "eur", role: "unit" },
    ]);
    expect(roles("$50")).toEqual([
      { text: "$", role: "unit" },
      { text: "50", role: "number" },
    ]);
  });

  it("highlights a full-line comment as `comment` (it is not prose)", () => {
    // Unlike prose, a comment-only line keeps its span even with a null value.
    expect(roles("# groceries below")).toEqual([{ text: "# groceries below", role: "comment" }]);
  });

  it("colours a trailing comment `comment` while the expression keeps its roles", () => {
    expect(roles("2 + 2   # rent")).toEqual([
      { text: "2", role: "number" },
      { text: "+", role: "operator" },
      { text: "2", role: "number" },
      { text: "# rent", role: "comment" },
    ]);
  });

  it("marks a resolving aggregate word `keyword` (like relative-date words)", () => {
    // `sum` resolves against the block above, so the line has a value and keeps
    // its spans; the word itself reads as a keyword, not a `variable` reference.
    expect(roles("10\n20\nsum")).toEqual([
      { text: "10", role: "number" },
      { text: "20", role: "number" },
      { text: "sum", role: "keyword" },
    ]);
    expect(roles("5\ntotal")).toEqual([
      { text: "5", role: "number" },
      { text: "total", role: "keyword" },
    ]);
  });

  it("emits no spans for a lone aggregate word with an empty block (prose)", () => {
    // Nothing above → `sum` doesn't resolve → the line is prose, so no colours.
    expect(roles("sum")).toEqual([]);
    expect(roles("prev")).toEqual([]);
  });

  it("marks function names `function` (commas have no span)", () => {
    expect(roles("min(3, 9)")).toEqual([
      { text: "min", role: "function" },
      { text: "3", role: "number" },
      { text: "9", role: "number" },
    ]);
  });

  it("marks a no-paren call name `function`, even when it doubles as a unit", () => {
    expect(roles("sqrt 16")).toEqual([
      { text: "sqrt", role: "function" },
      { text: "16", role: "number" },
    ]);
    // `min` before a number is the function (sugar), not the minute unit.
    expect(roles("min 5")).toEqual([
      { text: "min", role: "function" },
      { text: "5", role: "number" },
    ]);
    // `min` after a number is still the minute unit — distinguished by position.
    expect(roles("10 min")).toEqual([
      { text: "10", role: "number" },
      { text: "min", role: "unit" },
    ]);
  });
});
