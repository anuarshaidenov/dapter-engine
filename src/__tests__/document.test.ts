import { describe, expect, it } from "vitest";

import { evaluateDocument } from "../index.js";

const gutter = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);

describe("evaluateDocument", () => {
  it("passes plain text through with no result or error", () => {
    const result = evaluateDocument("lorem");
    expect(result.evaluations).toEqual([null]);
    expect(result.errors).toEqual([]);
  });

  it("evaluates a variable assignment and records it", () => {
    const result = evaluateDocument("lorem = 50");
    expect(result.evaluations.map((e) => e?.text)).toEqual(["50"]);
    expect(result.variables.lorem).toEqual({ kind: "number", value: 50 });
  });

  it("resolves references to variables defined above", () => {
    // The headline example from the design discussion.
    expect(gutter("lorem = 50\nipsum = lorem * 2")).toEqual(["50", "100"]);
  });

  it("keeps a result per line, aligned by index, including blanks", () => {
    expect(gutter("lorem\nlorem = 50\n\nipsum = lorem * 2")).toEqual([null, "50", null, "100"]);
  });

  it("isolates an error to its line and keeps evaluating the rest", () => {
    const result = evaluateDocument("a = 1\nb = 1 / 0\nc = a + 2");
    expect(gutter("a = 1\nb = 1 / 0\nc = a + 2")).toEqual(["1", "Division by zero", "3"]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ line: 1, code: "division-by-zero" });
  });

  it("reports an undefined reference used inside an expression", () => {
    const result = evaluateDocument("x = y + 1");
    expect(result.errors[0]).toMatchObject({ line: 0, code: "unknown-identifier" });
  });

  it("trims float noise and groups thousands when formatting", () => {
    expect(gutter("0.1 + 0.2")).toEqual(["0.3"]);
    expect(gutter("1000 * 1000")).toEqual(["1,000,000"]);
  });

  it("honours precedence and parentheses end-to-end", () => {
    expect(gutter("1 + 2 * 3")).toEqual(["7"]);
    expect(gutter("(1 + 2) * 3")).toEqual(["9"]);
  });

  it("expands `k`/`m`/`b` magnitude suffixes on numbers", () => {
    expect(gutter("10k")).toEqual(["10,000"]);
    expect(gutter("10k + 200")).toEqual(["10,200"]);
    expect(gutter("2.5m")).toEqual(["2,500,000"]);
    expect(gutter("1b")).toEqual(["1,000,000,000"]);
    expect(gutter("10K")).toEqual(["10,000"]); // case-insensitive
    expect(gutter("revenue = 10k\nrevenue * 12")).toEqual(["10,000", "120,000"]); // flows through variables
    expect(gutter("$10k")).toEqual(["$10,000.00"]); // and through a currency prefix
  });

  it("scales by spelled-out English slang for a thousand", () => {
    // `grand`/`band`/`rack`/`stack`/`bag` are all ×10³, like the `k` suffix.
    expect(gutter("5 grand")).toEqual(["5,000"]);
    expect(gutter("5 bands")).toEqual(["5,000"]);
    expect(gutter("3 racks")).toEqual(["3,000"]);
    expect(gutter("10 stacks")).toEqual(["10,000"]);
    expect(gutter("2 bags + 100")).toEqual(["2,100"]);
    // Singular and plural both resolve, spaced or not.
    expect(gutter("1 rack")).toEqual(["1,000"]);
    expect(gutter("5bands")).toEqual(["5,000"]);
  });

  it("scales by `bill` — slang for a hundred (×10²), singular and plural", () => {
    expect(gutter("5 bills")).toEqual(["500"]);
    expect(gutter("1 bill")).toEqual(["100"]);
    expect(gutter("3 bills + 50")).toEqual(["350"]);
  });

  it("ignores a trailing comment, leaving the expression result intact", () => {
    expect(gutter("2 + 2   # rent")).toEqual(["4"]);
    // The comment is not part of the value, and assignments still bind.
    const result = evaluateDocument("rent = 2000 # monthly\nrent * 12 # yearly");
    expect(result.evaluations.map((e) => e?.text ?? null)).toEqual(["2,000", "24,000"]);
    expect(result.variables.rent).toEqual({ kind: "number", value: 2000 });
    expect(result.errors).toEqual([]);
  });

  it("shows an empty gutter for a full-line comment and never errors on it", () => {
    // No value, no error — but the fold continues around it (line 0 ↔ line 2).
    expect(gutter("# groceries below")).toEqual([null]);
    expect(gutter("x = 5\n# a note\nx + 1")).toEqual(["5", null, "6"]);
    expect(evaluateDocument("# just a heading").errors).toEqual([]);
  });

  it("shows the result of a calculation that follows a prose label", () => {
    // The headline examples: a prose label + a value shows the value in the gutter.
    expect(gutter("flowers 4k")).toEqual(["4,000"]);
    expect(gutter("flowers 4k + 200")).toEqual(["4,200"]);
    expect(gutter("coffee $5")).toEqual(["$5.00"]);
    expect(gutter("rent 2000 usd")).toEqual(["$2,000.00"]);
  });

  it("shows a bare trailing number after a label (Soulver-style labels)", () => {
    expect(gutter("chapter 5")).toEqual(["5"]);
    expect(gutter("room 101")).toEqual(["101"]);
  });

  it("flows a labeled value into block sums and variables", () => {
    // A labeled line is a real value, so it joins the running block total…
    expect(gutter("coffee 5\nlunch 12\nsum")).toEqual(["5", "12", "17"]);
    // …and can be referenced once assigned.
    expect(gutter("budget = 100\nspent 30\nbudget - 30")).toEqual(["100", "30", "70"]);
  });

  it("never turns a labeled line into an error — it reads as prose instead", () => {
    // "budget 5 / 0" parses to a division-by-zero, but a stray bad calc buried in
    // prose shouldn't turn red: no result, no error.
    const result = evaluateDocument("budget 5 / 0");
    expect(result.evaluations).toEqual([null]);
    expect(result.errors).toEqual([]);
  });

  it("leaves pure prose with no trailing number untouched", () => {
    expect(gutter("note to self")).toEqual([null]);
    expect(gutter("buy milk tomorrow")).toEqual([null]);
  });

  it("keeps spaced units distinct from attached magnitude suffixes", () => {
    // Adjacency disambiguates: `10m` is ten million, `10 m` is ten metres, and
    // a unit glued to the number (`10km`, `5kg`) stays a quantity.
    expect(gutter("10m")).toEqual(["10,000,000"]);
    expect(gutter("10 m")).toEqual(["10 m"]);
    expect(gutter("10km")).toEqual(["10 km"]);
    expect(gutter("5kg")).toEqual(["5 kg"]);
  });
});

describe("evaluateDocument — transparent labels (Numi-style)", () => {
  it("ignores an unknown word right after a number, calculating around it", () => {
    // The headline ask: mixed labels drop out, the arithmetic remains.
    expect(gutter("3 apples + 293 mandarins / 2 * pi")).toEqual(["463.2433237509"]);
    expect(gutter("3 apples + 5 apples")).toEqual(["8"]);
  });

  it("surfaces the bare number of a number-bearing prose line", () => {
    expect(gutter("bought 3 apples")).toEqual(["3"]);
    expect(gutter("call 3 friends")).toEqual(["3"]);
    expect(gutter("chapter 3 notes")).toEqual(["3"]);
    expect(gutter("eggs 12")).toEqual(["12"]);
  });

  it("lets a real unit still bind through an intervening label word", () => {
    // "more" is a label, "days" is a duration unit — the unit still binds to 2.
    expect(gutter("wait 2 more days")).toEqual(["2 days"]);
    expect(gutter("budget 2000 usd - 300 rent")).toEqual(["$1,700.00"]);
  });

  it("drops an `of`-label that annotates a quantity, keeping the unit in the sum", () => {
    // The label sits after the whole quantity ("627263 kg"), joined by "of" — both
    // "of" and "apples" are transparent, so the unit still carries the arithmetic.
    expect(gutter("627263 kg of apples + 3737")).toEqual(["631,000 kg"]);
    expect(gutter("50 kg of flour")).toEqual(["50 kg"]);
    expect(gutter("2000 usd of savings + 500")).toEqual(["$2,500.00"]);
    // "of" only glues a label after a value — the percent-of operator (after a
    // "%", which never ends a value) is untouched.
    expect(gutter("20% of 300")).toEqual(["60"]);
    // A bare "<number> <unit> <word>" with no "of" reads adjectivally and stays
    // prose (a "5 year plan"), so it isn't turned into a calculation.
    expect(gutter("5 year plan")).toEqual([null]);
  });

  it("drops a label sitting in front of a number mid-expression", () => {
    // "appl" is a label prefix on 600000 (there's no operator between them), so it's
    // transparent: 627263 + 3737 + 600000 = 1,231,000, kept in kg.
    expect(gutter("627263 kg of apples + 3737 + appl 600000")).toEqual(["1,231,000 kg"]);
    expect(gutter("100 + eggs 12")).toEqual(["112"]);
    // A multi-word label in front of the number still vanishes.
    expect(gutter("10 + big red 5")).toEqual(["15"]);
    // But a lone reference in operand position (no number after it) is a real
    // undefined variable, so it still errors rather than silently vanishing.
    expect(evaluateDocument("x + 5").errors).toMatchObject([{ code: "unknown-identifier" }]);
  });

  it("takes the last number when two number-bearing runs can't join", () => {
    // No operator joins "3" and "4", so the earliest fully-parsing run wins → 4.
    expect(gutter("I have 3 apples and 4 oranges")).toEqual(["4"]);
  });

  it("keeps genuine prose and undefined references intact", () => {
    // No number → still prose; an unknown word in operand position → still an error.
    expect(gutter("note to self")).toEqual([null]);
    expect(gutter("call mom")).toEqual([null]);
    const undef = evaluateDocument("x + 5");
    expect(undef.errors).toMatchObject([{ code: "unknown-identifier" }]);
  });
});
