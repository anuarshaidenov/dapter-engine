import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";

const gutter = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);
const one = (text: string) => gutter(text)[0];

describe("percent — acceptance criteria", () => {
  it("renders a bare percentage", () => {
    expect(one("20%")).toBe("20%");
  });

  it("adds a percentage as a markup of the base", () => {
    expect(one("50 + 20%")).toBe("60");
  });

  it("subtracts a percentage as a discount of the base", () => {
    expect(one("200 - 10%")).toBe("180");
  });

  it("takes a percentage `of` a number", () => {
    expect(one("20% of 300")).toBe("60");
  });

  it("multiplies a number by a percentage", () => {
    expect(one("300 * 20%")).toBe("60");
  });
});

describe("percent — combinations", () => {
  it("the percentage must be the right operand of + / -", () => {
    expect(evaluateDocument("20% + 50").lines[0].value).toMatchObject({ kind: "error", code: "type-mismatch" });
  });

  it("compounds successive discounts left-to-right", () => {
    expect(one("100 - 10% - 10%")).toBe("81");
  });

  it("combines two percentages", () => {
    expect(one("10% + 5%")).toBe("15%");
    expect(one("10% - 5%")).toBe("5%");
    expect(one("20% * 30%")).toBe("6%");
    expect(one("20% of 50%")).toBe("10%");
    expect(one("50% / 2")).toBe("25%");
  });

  it("applies a percentage to a quantity", () => {
    expect(one("20% of 10 km")).toBe("2 km");
    expect(one("10 km + 20%")).toBe("12 km");
    expect(one("100 kg - 10%")).toBe("90 kg");
  });

  it("leaves prose containing `of` as text, not a calculation", () => {
    expect(gutter("out of office")).toEqual([null]);
    expect(evaluateDocument("out of office").errors).toEqual([]);
    expect(gutter("a couple of things")).toEqual([null]);
  });
});
