import { describe, expect, it } from "vitest";

import { parseNumberLiteral, tokenize } from "../lexer/lexer.js";

describe("tokenize", () => {
  it("emits an eof token for an empty line", () => {
    expect(tokenize("").map((t) => t.kind)).toEqual(["eof"]);
  });

  it("scans numbers including decimals", () => {
    const tokens = tokenize("3.5 + 10");
    expect(tokens.map((t) => t.kind)).toEqual(["number", "operator", "number", "eof"]);
    expect(tokens.filter((t) => t.kind === "number").map((t) => t.text)).toEqual(["3.5", "10"]);
  });

  it("scans an assignment", () => {
    expect(tokenize("lorem = 50").map((t) => t.kind)).toEqual(["identifier", "equals", "number", "eof"]);
  });

  it("tracks line-relative spans and skips whitespace", () => {
    const [num] = tokenize("  42");
    expect({ start: num.start, end: num.end, text: num.text }).toEqual({ start: 2, end: 4, text: "42" });
  });

  it("preserves unrecognised characters as unknown tokens", () => {
    expect(tokenize("@").map((t) => t.kind)).toEqual(["unknown", "eof"]);
  });

  it("emits a distinct percent token for '%'", () => {
    expect(tokenize("20%").map((t) => t.kind)).toEqual(["number", "percent", "eof"]);
  });

  it("stays dumb: units and keywords are just identifiers", () => {
    // The lexer never learns what `km` or `in` mean — that is the parser's job.
    expect(tokenize("10 km in mi").map((t) => t.kind)).toEqual([
      "number",
      "identifier",
      "identifier",
      "identifier",
      "eof",
    ]);
  });

  it("emits a currency token for $/€/£ glyphs, but currency codes stay identifiers", () => {
    expect(tokenize("$50").map((t) => t.kind)).toEqual(["currency", "number", "eof"]);
    expect(tokenize("€20").map((t) => t.kind)).toEqual(["currency", "number", "eof"]);
    // A suffix code is dumb-lexed as an identifier, like a unit.
    expect(tokenize("50 usd").map((t) => t.kind)).toEqual(["number", "identifier", "eof"]);
  });

  it("scans a `k`/`m`/`b` magnitude suffix as part of the number token", () => {
    expect(tokenize("10k").map((t) => t.text)).toEqual(["10k", ""]);
    expect(tokenize("10k + 200").map((t) => t.kind)).toEqual(["number", "operator", "number", "eof"]);
    expect(tokenize("2.5m").map((t) => t.text)).toEqual(["2.5m", ""]);
    // Case-insensitive, and a number token never grabs more than one suffix.
    expect(tokenize("10K").map((t) => t.text)).toEqual(["10K", ""]);
  });

  it("does not mistake a unit prefix for a magnitude suffix", () => {
    // A suffix counts only when it's a lone letter; `km`/`kg`/`mm` are longer
    // identifiers, so the number stops before them and the unit stays intact.
    expect(tokenize("10km").map((t) => t.text)).toEqual(["10", "km", ""]);
    expect(tokenize("5kg").map((t) => t.text)).toEqual(["5", "kg", ""]);
    expect(tokenize("10mm").map((t) => t.text)).toEqual(["10", "mm", ""]);
  });

  it("parseNumberLiteral applies the magnitude suffix", () => {
    expect(parseNumberLiteral("200")).toBe(200);
    expect(parseNumberLiteral("10k")).toBe(10000);
    expect(parseNumberLiteral("2.5m")).toBe(2500000);
    expect(parseNumberLiteral("1B")).toBe(1000000000);
  });

  it("emits a single comment token from `#` to end of line, with the right span", () => {
    // Full-line comment: one comment token covering `#` onward, then eof.
    const full = tokenize("# groceries below");
    expect(full.map((t) => t.kind)).toEqual(["comment", "eof"]);
    expect({ start: full[0].start, end: full[0].end, text: full[0].text }).toEqual({
      start: 0,
      end: 17,
      text: "# groceries below",
    });

    // Trailing comment: the expression lexes normally, then everything from `#`
    // is one comment token (leading whitespace before `#` is skipped, as always).
    const trailing = tokenize("2 + 2   # rent");
    expect(trailing.map((t) => t.kind)).toEqual(["number", "operator", "number", "comment", "eof"]);
    const comment = trailing.find((t) => t.kind === "comment")!;
    expect({ start: comment.start, end: comment.end, text: comment.text }).toEqual({
      start: 8,
      end: 14,
      text: "# rent",
    });
  });

  it("emits comma tokens so function calls can be parsed", () => {
    expect(tokenize("min(3, 9)").map((t) => t.kind)).toEqual([
      "identifier",
      "lparen",
      "number",
      "comma",
      "number",
      "rparen",
      "eof",
    ]);
  });
});
