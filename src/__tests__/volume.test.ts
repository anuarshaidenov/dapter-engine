import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";

const gutter = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);
const one = (text: string) => gutter(text)[0];

// Highlight role per token, keyed by its source slice (single-line inputs).
const roles = (text: string) => {
  const result = evaluateDocument(text);
  return result.tokens.map((span) => ({
    text: result.lines[span.line].source.slice(span.start, span.end),
    role: span.role,
  }));
};

describe("volume — named units", () => {
  it("attaches a volume unit to a number, rendering its canonical name", () => {
    expect(one("1 gallon")).toBe("1 gal");
    expect(one("2 cups")).toBe("2 cup");
    expect(one("3 tablespoons")).toBe("3 tbsp");
    expect(one("500 ml")).toBe("500 ml");
  });

  it("converts between volume units (US customary)", () => {
    expect(one("1 gallon in qt")).toBe("4 qt"); // 1 gal = 4 quarts exactly
    expect(one("2 pt in qt")).toBe("1 qt"); // 2 pints = 1 quart
    expect(one("4 qt in gal")).toBe("1 gal");
    expect(one("3 tsp in tbsp")).toBe("1 tbsp"); // 3 teaspoons = 1 tablespoon
    expect(one("16 tbsp in cup")).toBe("1 cup"); // 16 tbsp = 1 cup
  });

  it("bridges US customary and metric volume", () => {
    expect(one("1 gallon in liters")).toBe("3.785 l");
    expect(one("1 gallon in ml")).toBe("3,785.412 ml");
    expect(one("1 cup in ml")).toBe("236.588 ml");
  });

  it("adds same-dimension volumes, adopting the left unit", () => {
    expect(one("2 l + 500 ml")).toBe("2.5 l");
    expect(one("1 gallon + 1 qt")).toBe("1.25 gal");
  });

  it("errors adding a volume to a length (dimension mismatch)", () => {
    expect(evaluateDocument("1 gallon + 1 km").lines[0].value).toMatchObject({
      kind: "error",
      code: "type-mismatch",
    });
  });

  it("does not read `cup` as the `cu` cubic prefix (direct lookup wins)", () => {
    expect(one("2 cup")).toBe("2 cup");
  });
});

describe("volume — cubic-prefixed length units", () => {
  it("reads the spaced prefix forms `cu` and `cubic`", () => {
    expect(one("20 cu cm")).toBe("20 cm^3");
    expect(one("30 cubic inches")).toBe("30 inch^3");
    expect(one("2 cu m")).toBe("2 m^3");
  });

  it("reads the joined prefix form (`cbm`, `cbcm`)", () => {
    expect(one("11 cbm")).toBe("11 m^3");
    expect(one("250 cbcm")).toBe("250 cm^3");
  });

  it("treats a cubic-length quantity as a volume — convertible to named units", () => {
    expect(one("20 cu cm in ml")).toBe("20 ml"); // 1 cm³ = 1 ml
    expect(one("1000 cu cm in liters")).toBe("1 l");
    expect(one("1 cbm in liters")).toBe("1,000 l");
  });

  it("converts a named volume back into a cubic-length unit", () => {
    expect(one("1 liter in cu cm")).toBe("1,000 cm^3");
    expect(one("1 gallon in cubic inches")).toBe("231 inch^3"); // the definition of a US gallon
  });

  it("does the arithmetic across cubic and named volumes", () => {
    expect(one("1 cbm + 500 l")).toBe("1.5 m^3");
  });

  it("keeps a bare prefix word without a following length unit as prose", () => {
    // "cu" needs a length unit after it to form a volume; followed by a non-unit
    // ("apples") it isn't a calculation, so the line degrades to plain text — no
    // result, and crucially no spurious error.
    expect(gutter("5 cu apples")).toEqual([null]);
    expect(evaluateDocument("5 cu apples").errors).toEqual([]);
  });
});

describe("volume — highlighting", () => {
  it("colours a joined cubic unit as a unit", () => {
    expect(roles("11 cbm")).toEqual([
      { text: "11", role: "number" },
      { text: "cbm", role: "unit" },
    ]);
  });

  it("colours both the cubic prefix word and the length unit as units", () => {
    expect(roles("20 cu cm")).toEqual([
      { text: "20", role: "number" },
      { text: "cu", role: "unit" },
      { text: "cm", role: "unit" },
    ]);
  });
});
