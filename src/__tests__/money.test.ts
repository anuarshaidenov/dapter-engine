import { describe, expect, it } from "vitest";

import { evaluateDocument, type ExchangeRates } from "../index.js";

// Deterministic injected rates so conversions are reproducible: per the table
// convention (units per 1 reference, USD = 1), this is "1 USD = 2 EUR = 4 GBP".
const RATES: ExchangeRates = { USD: 1, EUR: 2, GBP: 4 };

const gutter = (text: string, rates: ExchangeRates = RATES) =>
  evaluateDocument(text, { rates }).evaluations.map((e) => e?.text ?? null);
const one = (text: string, rates: ExchangeRates = RATES) => gutter(text, rates)[0];

describe("money — acceptance criteria", () => {
  it("renders a prefix-symbol amount with 2 decimals", () => {
    expect(one("$50")).toBe("$50.00");
  });

  it("renders a suffix currency code (alias of the symbol)", () => {
    expect(one("50 usd")).toBe("$50.00");
  });

  it("adds two amounts of the same currency", () => {
    expect(one("$50 + $20")).toBe("$70.00");
  });

  it("applies a percentage markup to money", () => {
    expect(one("$50 + 20%")).toBe("$60.00");
  });

  it("scales money by a number", () => {
    expect(one("$50 * 3")).toBe("$150.00");
  });

  it("converts between currencies with `in` (1 USD = 2 EUR)", () => {
    expect(one("100 usd in eur")).toBe("€200.00");
  });
});

describe("money — arithmetic", () => {
  it("subtracts, scales, and divides by a number", () => {
    expect(one("$50 - $20")).toBe("$30.00");
    expect(one("3 * $50")).toBe("$150.00");
    expect(one("$100 / 4")).toBe("$25.00");
  });

  it("money / money cancels to a plain ratio", () => {
    expect(one("$100 / $25")).toBe("4");
  });

  it("a bare number in + / - adopts the money's currency", () => {
    expect(one("400 usd + 20")).toBe("$420.00");
    expect(one("$400 - 20")).toBe("$380.00");
    expect(one("20 + $400")).toBe("$420.00");
    expect(one("100 - €30")).toBe("€70.00");
  });

  it("applies discounts and `of` to money", () => {
    expect(one("$50 - 10%")).toBe("$45.00");
    expect(one("20% of $300")).toBe("$60.00");
    expect(one("100 usd - 10%")).toBe("$90.00");
  });

  it("groups thousands and keeps 2 decimals", () => {
    expect(one("$1000 + $250")).toBe("$1,250.00");
  });

  it("handles negative amounts (sign leads the symbol)", () => {
    expect(one("-$50")).toBe("-$50.00");
    expect(one("$20 - $50")).toBe("-$30.00");
  });

  it("absorbs float noise via 2-decimal display rounding", () => {
    expect(one("$0.10 + $0.20")).toBe("$0.30");
  });

  it("reports division of money by zero", () => {
    expect(evaluateDocument("$10 / 0", { rates: RATES }).lines[0].value).toMatchObject({ code: "division-by-zero" });
  });
});

describe("money — currencies & symbols", () => {
  it("supports €/£ prefixes", () => {
    expect(one("€200")).toBe("€200.00");
    expect(one("£10")).toBe("£10.00");
  });

  it("resolves word aliases as suffixes", () => {
    expect(one("50 dollars")).toBe("$50.00");
    expect(one("10 euros")).toBe("€10.00");
    expect(one("5 gbp")).toBe("£5.00");
  });

  it("does not steal the mass unit: `5 pounds` stays a weight, not GBP", () => {
    // `pound`/`pounds` resolve to the `lb` mass unit (units win over currencies).
    expect(one("5 pounds in kg")).toBe("2.268 kg");
  });

  it("money round-trips through the environment as a variable", () => {
    expect(gutter("price = $40\nprice * 2")).toEqual(["$40.00", "$80.00"]);
  });
});

describe("money — converting a variable (scope-aware `in`/`to`/`as` gate)", () => {
  it("converts a variable that holds money: `num = 200 usd` then `num in eur`", () => {
    expect(gutter("num = 200 usd\nnum in eur")).toEqual(["$200.00", "€400.00"]);
  });

  it("works for `to`/`as` and prefix-symbol assignments too", () => {
    expect(gutter("b = $50\nb to eur")).toEqual(["$50.00", "€100.00"]);
    expect(gutter("b = $50\nb as gbp")).toEqual(["$50.00", "£200.00"]);
  });

  it("converts a variable inside a larger expression", () => {
    expect(gutter("total = $40\ntotal * 2 in eur")).toEqual(["$40.00", "€160.00"]);
  });

  it("does not turn a number-valued variable into a conversion (stays prose)", () => {
    // `x` is a plain number, not convertible, so `x in eur` degrades to text —
    // no spurious "can't convert" error on a meaningless line.
    expect(gutter("x = 5\nx in eur")).toEqual(["5", null]);
    expect(evaluateDocument("x = 5\nx in eur", { rates: RATES }).errors).toEqual([]);
  });

  it("keeps prose with an undefined name as prose, not an error", () => {
    // `switch` is undefined and `min` is a unit; the gate must not read this as a
    // conversion (regression guard for the scope-aware gate).
    expect(gutter("switch to min")).toEqual([null]);
    expect(evaluateDocument("switch to min", { rates: RATES }).errors).toEqual([]);
  });
});

describe("money — cross-currency", () => {
  it("adds across currencies, adopting the LEFT currency", () => {
    // €20 → $10 at 1 USD = 2 EUR, so $50 + €20 = $60.00 (result in USD).
    expect(one("$50 + €20")).toBe("$60.00");
  });

  it("converts in both directions", () => {
    expect(one("200 eur in usd")).toBe("$100.00");
    expect(one("100 usd in gbp")).toBe("£400.00");
  });

  it("errors when a needed exchange rate is missing", () => {
    const result = evaluateDocument("100 usd in eur", { rates: { USD: 1 } });
    expect(result.lines[0].value).toMatchObject({ kind: "error", code: "type-mismatch" });
  });
});

describe("money — type errors", () => {
  it("rejects converting money to a unit and a quantity to a currency", () => {
    expect(evaluateDocument("$50 in km", { rates: RATES }).lines[0].value).toMatchObject({ code: "type-mismatch" });
    expect(evaluateDocument("10 km in usd", { rates: RATES }).lines[0].value).toMatchObject({ code: "type-mismatch" });
  });

  it("rejects multiplying money by money", () => {
    expect(evaluateDocument("$5 * $5", { rates: RATES }).lines[0].value).toMatchObject({ code: "type-mismatch" });
  });
});

describe("money — default rate table", () => {
  it("works with no injected rates", () => {
    // No second argument → DEFAULT_RATES; $50 needs no conversion.
    expect(evaluateDocument("$50").evaluations[0]?.text).toBe("$50.00");
  });

  it("converts using the static default table (1 USD = 0.92 EUR)", () => {
    expect(evaluateDocument("100 usd in eur").evaluations[0]?.text).toBe("€92.00");
  });
});

describe("money — prose passthrough is unaffected", () => {
  it("leaves words containing `to`/`as` as plain text", () => {
    expect(gutter("talk to bob")).toEqual([null]);
    expect(evaluateDocument("talk to bob", { rates: RATES }).errors).toEqual([]);
    expect(gutter("note to self")).toEqual([null]);
  });
});

describe("money — expanded currency registry", () => {
  // Units per 1 USD (table convention) for the currencies these cases touch.
  const WORLD: ExchangeRates = { USD: 1, KZT: 500, CHF: 0.8, CNY: 7, JPY: 150 };
  const at = (text: string) =>
    evaluateDocument(text, { rates: WORLD }).evaluations[0]?.text ?? null;

  it("formats a glyph currency tight to the number (prefix and suffix)", () => {
    expect(at("₸5000")).toBe("₸5,000.00");
    expect(at("5000 kzt")).toBe("₸5,000.00");
    expect(at("100 tenge")).toBe("₸100.00");
  });

  it("formats a code-only currency with a space (no unique glyph)", () => {
    expect(at("100 chf")).toBe("CHF 100.00");
    expect(at("50 cny")).toBe("CNY 50.00");
    expect(at("50 yuan")).toBe("CNY 50.00");
  });

  it("keeps ¥ mapped to JPY (no glyph collision with code-only CNY)", () => {
    expect(at("¥1000")).toBe("¥1,000.00");
  });

  it("converts USD into the new currencies", () => {
    expect(at("1 usd in kzt")).toBe("₸500.00");
    expect(at("2 usd in chf")).toBe("CHF 1.60");
  });
});
