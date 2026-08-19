import { describe, expect, it, vi } from "vitest";

import { evaluateDocument } from "../index.js";

// Every relative-date case is written against a fixed, INJECTED "now" so the
// suite is fully reproducible — the engine never reads a system clock. Noon UTC
// on 15 Jan 2024 (the instant the acceptance criteria are written against).
const NOW = Date.UTC(2024, 0, 15, 12, 0, 0);

const gutter = (text: string, now: number = NOW) =>
  evaluateDocument(text, { now }).evaluations.map((e) => e?.text ?? null);
const one = (text: string, now: number = NOW) => gutter(text, now)[0];

describe("dates — acceptance criteria (now = 2024-01-15 12:00 UTC)", () => {
  it("resolves today/tomorrow/yesterday to UTC calendar dates", () => {
    expect(one("today")).toBe("Jan 15, 2024");
    expect(one("tomorrow")).toBe("Jan 16, 2024");
    expect(one("yesterday")).toBe("Jan 14, 2024");
  });

  it("adds and subtracts durations from a date", () => {
    expect(one("today + 3 days")).toBe("Jan 18, 2024");
    expect(one("today + 2 weeks")).toBe("Jan 29, 2024");
    expect(one("today - 1 week")).toBe("Jan 8, 2024");
  });

  it("renders a bare duration literal", () => {
    expect(one("3 days")).toBe("3 days");
  });

  it("adds two durations", () => {
    expect(one("3 days + 4 days")).toBe("7 days");
  });

  it("scales a duration by a number", () => {
    expect(one("3 days * 2")).toBe("6 days");
  });

  it("gives the gap between two explicit dates as a duration", () => {
    expect(one("date(2024, 1, 20) - date(2024, 1, 15)")).toBe("5 days");
  });
});

describe("dates — relative literals & `now`", () => {
  it("resolves `now` to the exact injected instant (still that calendar day)", () => {
    expect(one("now")).toBe("Jan 15, 2024");
  });

  it("the difference between `now` and `today` is the time of day", () => {
    // now is noon, today is midnight → a 12-hour span.
    expect(one("now - today")).toBe("12 hours");
  });

  it("relative words are an env-first fallback — a variable shadows them", () => {
    expect(gutter("today = 5\ntoday + 1")).toEqual(["5", "6"]);
  });

  it("a lone relative word with no clock injected reads as prose", () => {
    // No `now` → `today` doesn't resolve → unknown identifier → prose (no result).
    expect(evaluateDocument("today").evaluations).toEqual([null]);
    expect(evaluateDocument("today").errors).toEqual([]);
  });

  it("a relative word inside an expression with no clock surfaces an error", () => {
    const result = evaluateDocument("today + 3 days");
    expect(result.lines[0].value).toMatchObject({ kind: "error", code: "unknown-identifier" });
  });
});

describe("dates — explicit `date(y, m, d)`", () => {
  it("constructs a UTC date with a 1-based month", () => {
    expect(one("date(2024, 1, 15)")).toBe("Jan 15, 2024");
    expect(one("date(2024, 12, 31)")).toBe("Dec 31, 2024");
  });

  it("works in arithmetic and assignments", () => {
    expect(one("date(2024, 3, 1) + 1 week")).toBe("Mar 8, 2024");
    expect(gutter("launch = date(2024, 6, 1)\nlaunch - 10 days")).toEqual(["Jun 1, 2024", "May 22, 2024"]);
  });

  it("rejects the wrong number of arguments", () => {
    expect(evaluateDocument("date(2024, 1)").lines[0].value).toMatchObject({ code: "type-mismatch" });
  });

  it("rejects non-number arguments", () => {
    expect(evaluateDocument("date(2024, 1, 1 km)").lines[0].value).toMatchObject({ code: "type-mismatch" });
  });
});

describe("dates — duration arithmetic", () => {
  it("subtracts durations and yields a duration", () => {
    expect(one("2 weeks - 3 days")).toBe("11 days");
  });

  it("divides a duration by a number", () => {
    expect(one("6 days / 2")).toBe("3 days");
  });

  it("divides a duration by a duration into a plain ratio", () => {
    expect(one("6 days / 2 days")).toBe("3");
  });

  it("renders a compound duration largest-unit-first", () => {
    expect(one("date(2024, 1, 20) - now")).toBe("4 days 12 hours");
  });

  it("renders a duration literal in its own unit, but a computed span compounds", () => {
    // A literal keeps the unit the user typed; only computed spans (a sum, a date
    // difference) fall back to the compound breakdown, which never auto-promotes
    // days into weeks.
    expect(one("1 week")).toBe("1 week");
    expect(one("3 days + 4 days")).toBe("7 days");
  });

  it("a zero span renders as 0 seconds", () => {
    expect(one("today - today")).toBe("0 seconds");
  });

  it("a negative span (earlier minus later) leads with a minus sign", () => {
    expect(one("date(2024, 1, 15) - date(2024, 1, 20)")).toBe("-5 days");
  });

  it("supports unary minus on a duration", () => {
    expect(one("-3 days + 5 days")).toBe("2 days");
  });
});

describe("dates — consistency between `5 hours` (quantity) and `3 days` (duration)", () => {
  it("a time-quantity coerces to a duration in date arithmetic", () => {
    // `5 hours` is a time-dimension quantity, but it works wherever a duration
    // does: added to a date here (the 5 hours don't change the calendar day).
    expect(one("today + 5 hours")).toBe("Jan 15, 2024");
  });

  it("mixing a duration and a time-quantity promotes to a compound duration", () => {
    expect(one("3 days + 5 hours")).toBe("3 days 5 hours");
    expect(one("2 days - 12 hours")).toBe("1 day 12 hours");
  });

  it("two time-quantities with no date partner stay a quantity (Phase 2 intact)", () => {
    expect(one("5 hours + 2 hours")).toBe("7 h");
  });
});

describe("dates — type errors for nonsense combinations", () => {
  it("rejects adding two dates", () => {
    expect(evaluateDocument("today + tomorrow", { now: NOW }).lines[0].value).toMatchObject({
      code: "type-mismatch",
    });
  });

  it("rejects multiplying or dividing a date", () => {
    expect(evaluateDocument("today * 2", { now: NOW }).lines[0].value).toMatchObject({ code: "type-mismatch" });
    expect(evaluateDocument("today / 2", { now: NOW }).lines[0].value).toMatchObject({ code: "type-mismatch" });
  });

  it("rejects adding a length to a date or duration", () => {
    expect(evaluateDocument("today + 10 km", { now: NOW }).lines[0].value).toMatchObject({ code: "type-mismatch" });
    expect(evaluateDocument("3 days + 10 km", { now: NOW }).lines[0].value).toMatchObject({ code: "type-mismatch" });
  });

  it("reports division of a duration by zero", () => {
    expect(evaluateDocument("3 days / 0", { now: NOW }).lines[0].value).toMatchObject({ code: "division-by-zero" });
  });
});

describe("dates — prose passthrough is unaffected", () => {
  it("leaves prose containing relative words / `date` as plain text", () => {
    expect(gutter("meeting today")).toEqual([null]);
    expect(evaluateDocument("meeting today", { now: NOW }).errors).toEqual([]);
    expect(gutter("due date")).toEqual([null]);
    expect(gutter("call mom tomorrow")).toEqual([null]);
  });

  it("month/year are durations of an average length, but prose around them stays prose", () => {
    // `1 month` is now a duration (rendered in its own unit), no longer prose...
    expect(gutter("1 month")).toEqual(["1 month"]);
    // ...but a trailing word still isn't a calculation, so it degrades to text.
    expect(gutter("5 year plan")).toEqual([null]);
    expect(evaluateDocument("5 year plan").errors).toEqual([]);
  });
});

describe("dates — duration conversions (`in`/`to`/`as`)", () => {
  it("converts a duration into another duration unit", () => {
    // month/year use a Gregorian average: 365.2425 days/year, /12 per month.
    expect(one("1 month in days")).toBe("30.437 days");
    expect(one("1 year in months")).toBe("12 months");
    expect(one("7 days in weeks")).toBe("1 week");
    expect(one("2 weeks in days")).toBe("14 days");
    expect(one("12 months in years")).toBe("1 year");
  });

  it("converts a time-quantity (`48 hours`) into a duration unit", () => {
    expect(one("48 hours in days")).toBe("2 days");
  });

  it("converts a duration into a time unit (a quantity)", () => {
    expect(one("1 day in hours")).toBe("24 h");
    expect(one("2 days in hours")).toBe("48 h");
  });

  it("converts a variable holding a duration", () => {
    expect(gutter("d = 1 month\nd in days")).toEqual(["1 month", "30.437 days"]);
  });

  it("rejects converting a non-time value to a duration unit", () => {
    expect(evaluateDocument("1 km in months").lines[0].value).toMatchObject({ code: "type-mismatch" });
  });

  it("leaves a bare date un-converted to a duration unit (prose, not an error)", () => {
    // `today` is an instant, not a span — `today in days` isn't a calculation.
    expect(gutter("today in days")).toEqual([null]);
    expect(evaluateDocument("today in days", { now: NOW }).errors).toEqual([]);
  });
});

describe("dates — purity & determinism", () => {
  it("never calls Date.now() — time is injected, not read", () => {
    const spy = vi.spyOn(Date, "now");
    evaluateDocument("today + 3 days\n3 days + 4 days\ndate(2024, 1, 15)\nnow", { now: NOW });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("is fully deterministic for a given injected now", () => {
    const run = () => evaluateDocument("today\ntomorrow + 1 week", { now: NOW }).evaluations.map((e) => e?.text);
    expect(run()).toEqual(run());
    expect(run()).toEqual(["Jan 15, 2024", "Jan 23, 2024"]);
  });
});

describe("dates — highlighting & parsing", () => {
  it("marks relative words as keywords and duration units as units", () => {
    const result = evaluateDocument("today + 3 days", { now: NOW });
    const roles = result.tokens.map((s) => ({ text: result.lines[s.line].source.slice(s.start, s.end), role: s.role }));
    expect(roles).toEqual([
      { text: "today", role: "keyword" },
      { text: "+", role: "operator" },
      { text: "3", role: "number" },
      { text: "days", role: "unit" },
    ]);
  });

  it("highlights `date(` as a function call", () => {
    const result = evaluateDocument("date(2024, 1, 15)");
    const dateToken = result.tokens.find((s) => result.lines[s.line].source.slice(s.start, s.end) === "date");
    expect(dateToken?.role).toBe("function");
  });
});
