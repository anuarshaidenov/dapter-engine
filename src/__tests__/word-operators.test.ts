import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";
import { tokenize } from "../lexer/lexer.js";
import { parse } from "../parser/parser.js";
import { highlightSpans } from "../highlight/spans.js";

const parseLine = (src: string) => parse(tokenize(src), src);
const result = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);

describe("word operators", () => {
  it("evaluates `8 times 9` as multiplication", () => {
    expect(result("8 times 9")).toEqual(["72"]);
  });

  it("supports plus / minus / over alongside times", () => {
    expect(result("3 plus 4")).toEqual(["7"]);
    expect(result("10 minus 6")).toEqual(["4"]);
    expect(result("10 over 2")).toEqual(["5"]);
  });

  it("is case-insensitive", () => {
    expect(result("8 TIMES 9")).toEqual(["72"]);
  });

  it("parses to the same binary node as the punctuation form", () => {
    expect(parseLine("8 times 9")).toMatchObject({
      type: "expression",
      expr: { type: "binary", op: "*", left: { value: 8 }, right: { value: 9 } },
    });
  });

  it("honours precedence and associativity from the INFIX table", () => {
    // `times` binds tighter than `plus`, exactly like `*` over `+`.
    expect(result("2 plus 3 times 4")).toEqual(["14"]);
    // Mixes freely with the punctuation form.
    expect(result("2 + 3 times 4")).toEqual(["14"]);
  });

  it("composes with variables", () => {
    expect(result("x = 6\nx times 7")).toEqual(["6", "42"]);
  });

  it("degrades a lone word in prose to text (no spurious calculation)", () => {
    // No right operand → ParseError → plain text, like "rang 8 times".
    expect(parseLine("rang 8 times")).toEqual({ type: "text", raw: "rang 8 times" });
    expect(result("rang 8 times")).toEqual([null]);
  });

  it("colours a word operator as an operator, not an undefined reference", () => {
    const spans = highlightSpans(tokenize("8 times 9"), () => false);
    const times = spans.find((s) => s.start === 2);
    expect(times?.role).toBe("operator");
  });
});
