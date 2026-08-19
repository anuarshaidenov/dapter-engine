import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";

const gutter = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);
const one = (text: string) => gutter(text)[0];

describe("units — acceptance criteria", () => {
  it("adds quantities of the same dimension, adopting the left unit", () => {
    expect(one("10 km + 5 m")).toBe("10.005 km");
  });

  it("converts between units with `in`", () => {
    expect(one("1 kg in g")).toBe("1,000 g");
  });

  it("converts km to mi (approx, rounded to 3 decimals)", () => {
    expect(one("100 km in mi")).toBe("62.137 mi");
  });

  it("scales a quantity by a number, keeping the unit", () => {
    expect(one("2 m * 3")).toBe("6 m");
  });

  it("divides quantities into a compound unit", () => {
    expect(one("6 m / 2 s")).toBe("3 m/s");
  });

  it("errors on incompatible dimensions", () => {
    const result = evaluateDocument("1 km + 1 kg");
    expect(result.lines[0].value).toMatchObject({ kind: "error", code: "type-mismatch" });
    expect(result.errors[0]).toMatchObject({ line: 0, code: "type-mismatch" });
  });

  it("reads a trailing label word as a bare number (transparent labels)", () => {
    // `apples` isn't a unit, so it's a transparent label: the line calculates as
    // the bare number 5, no error. (An unknown word after a number is a label,
    // Numi-style — see document.ts stripLabelWords.)
    const result = evaluateDocument("5 apples");
    expect(result.evaluations.map((e) => e?.text)).toEqual(["5"]);
    expect(result.errors).toEqual([]);
  });
});

describe("units — quantity arithmetic", () => {
  it("keeps the left operand's unit on subtraction too", () => {
    expect(one("1 km - 500 m")).toBe("0.5 km");
    expect(one("500 m - 1 km")).toBe("-500 m");
  });

  it("the result unit depends on which operand is on the left", () => {
    expect(one("5 m + 1 km")).toBe("1,005 m");
    expect(one("1 km + 5 m")).toBe("1.005 km");
  });

  it("scales regardless of operand order", () => {
    expect(one("3 * 2 m")).toBe("6 m");
    expect(one("10 km / 4")).toBe("2.5 km");
  });

  it("a bare number in + / - adopts the quantity's unit (mirrors money)", () => {
    expect(one("2 km + 2")).toBe("4 km");
    expect(one("2 km - 2")).toBe("0 km");
    expect(one("2 + 2 km")).toBe("4 km");
    expect(one("5 + 2 ft")).toBe("7 ft");
    expect(one("10 inches - 3")).toBe("7 inch"); // alias renders canonically
    // The number is read in the *display* unit, not the base, so it survives
    // a converted display unit: 1 km + 1 means 1 km + 1 km = 2 km.
    expect(one("1 km + 1")).toBe("2 km");
  });

  it("a number-valued variable plus a quantity still adopts the unit", () => {
    expect(gutter("n = 2\nn + 3 km")).toEqual(["2", "5 km"]);
    expect(gutter("d = 3 km\nd + 2")).toEqual(["3 km", "5 km"]);
  });

  it("collapses to a plain number when dimensions cancel", () => {
    expect(one("6 m / 2 m")).toBe("3");
    expect(one("1 km / 1 m")).toBe("1,000");
    expect(one("100 cm / 1 m")).toBe("1");
  });

  it("preserves the typed units in a compound result", () => {
    expect(one("6 km / 2 s")).toBe("3 km/s");
  });

  it("builds an inverse-dimension quantity from number / quantity", () => {
    expect(one("1 / 2 s")).toBe("0.5 1/s");
  });

  it("resolves unit aliases", () => {
    expect(one("2 kilometers in m")).toBe("2,000 m");
    expect(one("1 hour in min")).toBe("60 min");
  });

  it("supports unary minus on a quantity", () => {
    expect(one("-5 km in m")).toBe("-5,000 m");
  });

  it("reports division by zero through quantities", () => {
    expect(evaluateDocument("6 m / 0 s").lines[0].value).toMatchObject({ code: "division-by-zero" });
  });
});

describe("units — conversion", () => {
  it("converts mass and time as well as length", () => {
    expect(one("2 lb in g")).toBe("907.185 g");
    expect(one("90 min in h")).toBe("1.5 h");
  });

  it("errors converting across dimensions", () => {
    expect(evaluateDocument("1 kg in m").lines[0].value).toMatchObject({ kind: "error", code: "type-mismatch" });
  });

  it("converts a whole sum (conversion binds below + -)", () => {
    expect(one("500 m + 500 m in km")).toBe("1 km");
  });

  it("leaves prose containing `to`/`as` as text, not a calculation", () => {
    expect(gutter("note to self")).toEqual([null]);
    expect(evaluateDocument("note to self").errors).toEqual([]);
    expect(gutter("treat as needed")).toEqual([null]);
  });

  it("variables defined as quantities round-trip through the environment", () => {
    const result = evaluateDocument("dist = 3 km\ndist * 2");
    expect(result.evaluations.map((e) => e?.text)).toEqual(["3 km", "6 km"]);
  });

  it("converts a variable that holds a quantity: `d = 100 km` then `d in mi`", () => {
    expect(gutter("d = 100 km\nd in mi")).toEqual(["100 km", "62.137 mi"]);
  });
});

describe("units — Phase 1 behaviour is unchanged", () => {
  it("still passes plain text through and computes plain arithmetic", () => {
    expect(gutter("lorem\n1 + 2 * 3\n(1 + 2) * 3\n0.1 + 0.2")).toEqual([null, "7", "9", "0.3"]);
  });
});
