import { describe, expect, it } from "vitest";

import {
  blocksEqual,
  envSnapshotsEqual,
  valuesEqual,
} from "../values/equality.js";
import {
  datetimeValue,
  durationValue,
  errorValue,
  moneyValue,
  numberValue,
  percentValue,
  quantityValue,
  type DisplayUnit,
  type Value,
} from "../values/value.js";

// These helpers are sound-for-caching: never a false positive (that would splice
// a stale line), false negatives allowed (they just skip a reuse). The tests
// pin the exact per-kind rules and the deliberately-conservative choices
// (`Object.is` numerics, order-sensitive unit terms).

describe("valuesEqual — same kind, equal", () => {
  it("number / percent / money / datetime / duration by content", () => {
    expect(valuesEqual(numberValue(5), numberValue(5))).toBe(true);
    expect(valuesEqual(percentValue(20), percentValue(20))).toBe(true);
    expect(valuesEqual(moneyValue(10, "USD"), moneyValue(10, "USD"))).toBe(true);
    expect(valuesEqual(datetimeValue(1000), datetimeValue(1000))).toBe(true);
    expect(valuesEqual(durationValue(3600), durationValue(3600))).toBe(true);
  });

  it("reference fast path (identical object)", () => {
    const v = numberValue(7);
    expect(valuesEqual(v, v)).toBe(true);
  });

  it("duration with matching display units", () => {
    const unit = { name: "month", plural: "months", unitMs: 2_592_000_000 };
    expect(valuesEqual(durationValue(unit.unitMs, unit), durationValue(unit.unitMs, { ...unit }))).toBe(true);
  });

  it("error by code + message", () => {
    expect(
      valuesEqual(errorValue("type-mismatch", "1 km + 1 kg"), errorValue("type-mismatch", "1 km + 1 kg")),
    ).toBe(true);
  });
});

describe("valuesEqual — same kind, unequal", () => {
  it("differing scalar content", () => {
    expect(valuesEqual(numberValue(5), numberValue(6))).toBe(false);
    expect(valuesEqual(percentValue(20), percentValue(21))).toBe(false);
    expect(valuesEqual(datetimeValue(1000), datetimeValue(1001))).toBe(false);
    expect(valuesEqual(durationValue(3600), durationValue(7200))).toBe(false);
  });

  it("money differing only by currency", () => {
    expect(valuesEqual(moneyValue(10, "USD"), moneyValue(10, "EUR"))).toBe(false);
  });

  it("duration: one unit present, the other absent", () => {
    const unit = { name: "month", plural: "months", unitMs: 2_592_000_000 };
    expect(valuesEqual(durationValue(unit.unitMs, unit), durationValue(unit.unitMs))).toBe(false);
  });

  it("duration: differing unit fields", () => {
    const a = { name: "month", plural: "months", unitMs: 2_592_000_000 };
    const b = { name: "week", plural: "weeks", unitMs: 604_800_000 };
    expect(valuesEqual(durationValue(a.unitMs, a), durationValue(a.unitMs, b))).toBe(false);
  });

  it("error differing by code or message", () => {
    expect(valuesEqual(errorValue("syntax", "x"), errorValue("division-by-zero", "x"))).toBe(false);
    expect(valuesEqual(errorValue("syntax", "x"), errorValue("syntax", "y"))).toBe(false);
  });
});

describe("valuesEqual — numeric edge cases", () => {
  it("NaN ≡ NaN (deterministic propagation ⇒ safe)", () => {
    expect(valuesEqual(numberValue(NaN), numberValue(NaN))).toBe(true);
  });

  it("0 ≢ −0 (conservative: they can format differently)", () => {
    expect(valuesEqual(numberValue(0), numberValue(-0))).toBe(false);
  });
});

describe("valuesEqual — cross-kind is always false", () => {
  it("never equates different kinds even with the same scalar", () => {
    expect(valuesEqual(numberValue(20), percentValue(20))).toBe(false);
    expect(valuesEqual(numberValue(10), moneyValue(10, "USD"))).toBe(false);
    expect(valuesEqual(datetimeValue(1000), durationValue(1000))).toBe(false);
  });
});

describe("valuesEqual — quantities", () => {
  const unit: DisplayUnit = { terms: [{ name: "km", exponent: 1 }], factor: 1000 };

  it("equal value + dimension + display unit", () => {
    expect(
      valuesEqual(quantityValue(5000, { length: 1 }, unit), quantityValue(5000, { length: 1 }, { ...unit, terms: [...unit.terms] })),
    ).toBe(true);
  });

  it("dimension nesting: {length:1} ≡ {length:1, time:0} (absent key ≡ 0)", () => {
    expect(
      valuesEqual(quantityValue(5000, { length: 1 }, unit), quantityValue(5000, { length: 1, time: 0 }, unit)),
    ).toBe(true);
  });

  it("differing dimension", () => {
    expect(
      valuesEqual(quantityValue(5000, { length: 1 }, unit), quantityValue(5000, { mass: 1 }, unit)),
    ).toBe(false);
  });

  it("differing display factor", () => {
    expect(
      valuesEqual(
        quantityValue(5000, { length: 1 }, unit),
        quantityValue(5000, { length: 1 }, { ...unit, factor: 1 }),
      ),
    ).toBe(false);
  });

  it("reordered unit terms → false (order-sensitive on purpose)", () => {
    const ab: DisplayUnit = {
      terms: [
        { name: "km", exponent: 1 },
        { name: "h", exponent: -1 },
      ],
      factor: 1000 / 3600,
    };
    const ba: DisplayUnit = {
      terms: [
        { name: "h", exponent: -1 },
        { name: "km", exponent: 1 },
      ],
      factor: 1000 / 3600,
    };
    expect(valuesEqual(quantityValue(1, { length: 1, time: -1 }, ab), quantityValue(1, { length: 1, time: -1 }, ba))).toBe(
      false,
    );
  });
});

describe("envSnapshotsEqual", () => {
  it("equal when same keys map to equal values", () => {
    expect(
      envSnapshotsEqual({ a: numberValue(1), b: moneyValue(2, "USD") }, { a: numberValue(1), b: moneyValue(2, "USD") }),
    ).toBe(true);
  });

  it("false when a key's value differs", () => {
    expect(envSnapshotsEqual({ a: numberValue(1) }, { a: numberValue(2) })).toBe(false);
  });

  it("false when the key set differs (extra key on either side)", () => {
    expect(envSnapshotsEqual({ a: numberValue(1) }, { a: numberValue(1), b: numberValue(2) })).toBe(false);
    expect(envSnapshotsEqual({ a: numberValue(1), b: numberValue(2) }, { a: numberValue(1) })).toBe(false);
  });

  it("false when keys are disjoint but counts match", () => {
    expect(envSnapshotsEqual({ a: numberValue(1) }, { b: numberValue(1) })).toBe(false);
  });

  it("empty snapshots are equal", () => {
    expect(envSnapshotsEqual({}, {})).toBe(true);
  });
});

describe("blocksEqual", () => {
  it("equal when same length + pairwise equal", () => {
    expect(blocksEqual([numberValue(1), numberValue(2)], [numberValue(1), numberValue(2)])).toBe(true);
  });

  it("false on differing length", () => {
    expect(blocksEqual([numberValue(1)], [numberValue(1), numberValue(2)])).toBe(false);
  });

  it("false on a differing element", () => {
    expect(blocksEqual([numberValue(1), numberValue(2)], [numberValue(1), numberValue(3)])).toBe(false);
  });

  it("empty blocks are equal", () => {
    const values: Value[] = [];
    expect(blocksEqual(values, [])).toBe(true);
  });
});
