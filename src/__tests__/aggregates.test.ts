import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";

// The right-gutter string per line (null where a line carries no value), the
// same projection the editor renders. Aggregates show their result like any line.
const gutter = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);

describe("aggregate words", () => {
  describe("sum / total", () => {
    it("sums the result-bearing lines in the block", () => {
      // The headline example: the running total of the lines above.
      expect(gutter("2 + 2\n10\nsum")).toEqual(["4", "10", "14"]);
      expect(gutter("2 + 2\n10\ntotal")).toEqual(["4", "10", "14"]);
    });

    it("sums money, reusing the `+` rules (same currency)", () => {
      expect(gutter("$5 + $3\n20 usd\ntotal")).toEqual(["$8.00", "$20.00", "$28.00"]);
    });

    it("sums same-dimension quantities, adopting the first unit", () => {
      // Reuses quantity `+`: 10 km + 5 m = 10.005 km (left unit wins).
      expect(gutter("10 km\n5 m\nsum")).toEqual(["10 km", "5 m", "10.005 km"]);
    });

    it("resolves inside a larger expression, not just alone", () => {
      expect(gutter("10\n20\nsum * 2")).toEqual(["10", "20", "60"]);
    });
  });

  describe("average / avg", () => {
    it("averages the block (sum over count)", () => {
      expect(gutter("10\n20\n30\naverage")).toEqual(["10", "20", "30", "20"]);
      expect(gutter("10\n20\n30\navg")).toEqual(["10", "20", "30", "20"]);
    });

    it("averages money", () => {
      expect(gutter("$10\n$20\naverage")).toEqual(["$10.00", "$20.00", "$15.00"]);
    });
  });

  describe("prev / previous", () => {
    it("is the immediately preceding result-bearing line's value", () => {
      expect(gutter("10\n20\nprev")).toEqual(["10", "20", "20"]);
      expect(gutter("10\n20\nprevious")).toEqual(["10", "20", "20"]);
    });

    it("sees an aggregate line as a value too (results join the block)", () => {
      // `sum` is itself result-bearing, so `prev` below it reads the sum.
      expect(gutter("10\n20\nsum\nprev")).toEqual(["10", "20", "30", "30"]);
    });
  });

  describe("block boundaries", () => {
    it("resets at a blank line — the running total starts over", () => {
      expect(gutter("10\n20\nsum\n\n5\nsum")).toEqual(["10", "20", "30", null, "5", "5"]);
    });

    it("does not reset on a comment line (it contributes nothing but is not blank)", () => {
      expect(gutter("10\n# a note\n20\nsum")).toEqual(["10", null, "20", "30"]);
    });

    it("does not reset on a prose line (contributes nothing, not a reset)", () => {
      expect(gutter("10\nhello there\n20\nsum")).toEqual(["10", null, "20", "30"]);
    });

    it("does not reset on an error line, and skips its (absent) value", () => {
      // The bad line is dropped from the total but doesn't end the block: sum = 10.
      expect(gutter("10\n1 km + 1 kg\nsum")).toEqual(["10", "Incompatible units", "10"]);
    });
  });

  describe("mixed-kind block → type-mismatch", () => {
    it("errors exactly as a manual `+` would for incompatible quantities", () => {
      expect(gutter("10 km\n5 kg\nsum")).toEqual(["10 km", "5 kg", "Incompatible units"]);
      const result = evaluateDocument("10 km\n5 kg\nsum");
      expect(result.errors).toEqual([{ line: 2, span: expect.anything(), code: "type-mismatch", message: "Incompatible units" }]);
    });

    it("errors when summing a quantity and money (no special casing)", () => {
      const result = evaluateDocument("10 km\n$5\nsum");
      expect(result.errors[0]).toMatchObject({ line: 2, code: "type-mismatch" });
    });
  });

  describe("empty block → prose", () => {
    it("a lone aggregate word with nothing above stays prose (no value, no error)", () => {
      for (const word of ["sum", "total", "average", "avg", "prev", "previous"]) {
        const result = evaluateDocument(word);
        expect(result.evaluations).toEqual([null]);
        expect(result.errors).toEqual([]);
      }
    });

    it("a blank line empties the block, so a following aggregate is prose again", () => {
      const result = evaluateDocument("5\n\nsum");
      expect(result.evaluations.map((e) => e?.text ?? null)).toEqual(["5", null, null]);
      expect(result.errors).toEqual([]);
    });

    it("but an aggregate inside an expression with an empty block is an error, not prose", () => {
      // `sum + 1` looks like a calculation, so an unresolved `sum` errors (the
      // call analogue of `foo + 1`), unlike a lone bare word which degrades to prose.
      const result = evaluateDocument("sum + 1");
      expect(result.errors[0]).toMatchObject({ line: 0, code: "unknown-identifier" });
    });
  });

  describe("shadowing — a variable beats the keyword", () => {
    it("`sum = 5` makes `sum` below resolve to the variable, not the running total", () => {
      // The block would total 5 + 10 = 15, but the env binding wins → 5.
      expect(gutter("sum = 5\n10\nsum")).toEqual(["5", "10", "5"]);
    });

    it("shadowing holds for `total`/`prev` too", () => {
      expect(gutter("2\n3\ntotal = 100\ntotal")).toEqual(["2", "3", "100", "100"]);
      expect(gutter("prev = 7\n9\nprev")).toEqual(["7", "9", "7"]);
    });
  });
});
