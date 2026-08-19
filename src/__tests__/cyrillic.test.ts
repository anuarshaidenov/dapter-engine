import { describe, expect, it } from "vitest";

import { evaluateDocument, type ExchangeRates } from "../index.js";

// Russian (Cyrillic) aliases for every user-typed token — units, keywords,
// aggregates, dates, functions, and currencies. Aliases are purely additive —
// the English suite still passes unchanged — and resolve case-insensitively.

const gutter = (text: string) => evaluateDocument(text).evaluations.map((e) => e?.text ?? null);
const one = (text: string) => gutter(text)[0];

// A fixed injected `now` for the date cases (noon UTC, 15 Jan 2024), so the
// suite is reproducible — the engine never reads a system clock.
const NOW = Date.UTC(2024, 0, 15, 12, 0, 0);
const onAt = (text: string) => evaluateDocument(text, { now: NOW }).evaluations.map((e) => e?.text ?? null)[0];

// The highlight role per token, by source slice — for the collision/highlight cases.
const roles = (text: string) => {
  const result = evaluateDocument(text);
  return result.tokens.map((s) => ({ text: result.lines[s.line].source.slice(s.start, s.end), role: s.role }));
};

describe("cyrillic — magnitude suffixes & words (lexer)", () => {
  it("scales a bare number by к / м / б (aliases of k / m / b)", () => {
    expect(one("10к")).toBe("10,000");
    expect(one("2.5м")).toBe("2,500,000");
    expect(one("1б")).toBe("1,000,000,000");
  });

  it("is case-insensitive (uppercase Cyrillic suffix)", () => {
    expect(one("10К")).toBe("10,000");
    expect(one("2.5М")).toBe("2,500,000");
  });

  it("works in arithmetic and through a currency prefix, like the Latin suffix", () => {
    expect(one("10к + 200")).toBe("10,200");
    expect(one("$10к")).toBe("$10,000.00");
  });

  it("scales by a spelled-out magnitude word `косарь`/`косаря`/`косарей`", () => {
    // The fun one: "kosar" slang for a thousand. Resolves spaced or unspaced.
    expect(one("5 косарей")).toBe("5,000");
    expect(one("5косарей")).toBe("5,000");
    expect(one("1 косарь")).toBe("1,000");
    expect(one("2 косаря + 100")).toBe("2,100");
  });

  it("scales by `лям`/`ляма`/`лямов` (slang for a million)", () => {
    expect(one("5 лямов")).toBe("5,000,000");
    expect(one("1 лям")).toBe("1,000,000");
    expect(one("2.5 ляма")).toBe("2,500,000");
    expect(one("3 лямов + 500к")).toBe("3,500,000");
  });

  it("a bare magnitude word with no number is plain prose (no result, no error)", () => {
    const result = evaluateDocument("косарей");
    expect(result.evaluations).toEqual([null]);
    expect(result.errors).toEqual([]);
  });
});

describe("cyrillic — suffix/unit disambiguation (the к/м collision)", () => {
  it("a single-letter suffix attaches only to a BARE number (no space, lone letter)", () => {
    // `10м` is ten million; `10 м` (spaced) and `10мм`/`10км` (two letters) are
    // quantities — the same adjacency rule as Latin `10m` vs `10 m`.
    expect(one("10м")).toBe("10,000,000");
    expect(one("10 м")).toBe("10 m");
    expect(one("10мм")).toBe("10 mm");
    expect(one("10км")).toBe("10 km");
  });

  it("`к`/`б` name no unit, so a spaced single letter is a transparent label", () => {
    // Attached (`10к`) the letter is a magnitude suffix (10,000). Spaced, `к`/`б`
    // are neither a unit nor a magnitude word, so they read as a plain label on
    // the number — the line calculates as the bare 10, no error.
    expect(gutter("10 к")).toEqual(["10"]);
    expect(gutter("10 б")).toEqual(["10"]);
    expect(evaluateDocument("10 к").errors).toEqual([]);
  });

  it("`10мин` keeps the minute unit (a second letter follows the suffix)", () => {
    expect(one("10мин")).toBe("10 min");
    expect(one("10 мин")).toBe("10 min");
  });
});

describe("cyrillic — units & conversions", () => {
  it("converts mass with `в` (alias of in/to/as)", () => {
    expect(one("1 кг в г")).toBe("1,000 g");
  });

  it("converts length with `в`", () => {
    expect(one("100 км в ми")).toBe("62.137 mi");
    expect(one("2 километра в м")).toBe("2,000 m");
  });

  it("converts time with `в`", () => {
    expect(one("1 час в мин")).toBe("60 min");
    expect(one("90 мин в ч")).toBe("1.5 h");
  });

  it("does quantity arithmetic in Cyrillic units, adopting the left unit", () => {
    expect(one("10 км + 5 м")).toBe("10.005 km");
    expect(one("2 кг + 3")).toBe("5 kg"); // bare number adopts the unit
  });

  it("resolves Cyrillic unit aliases and declensions", () => {
    expect(one("2 метра")).toBe("2 m");
    expect(one("3 фунта в г")).toBe("1,360.777 g");
    expect(one("5 унций в г")).toBe("141.748 g");
  });

  it("resolves the prepositional-plural declension after `в` (в милях/фунтах/метрах)", () => {
    // The natural way to phrase a conversion target in Russian ("сколько это в
    // милях") is the prepositional plural — alongside the nominative `мили`.
    expect(one("100 км в милях")).toBe("62.137 mi");
    expect(one("5 кг в фунтах")).toBe("11.023 lb");
    expect(one("1 миля в метрах")).toBe("1,609.344 m");
    expect(one("1 час в минутах")).toBe("60 min");
  });

  it("is case-insensitive for units and the conversion keyword", () => {
    expect(one("10 КМ в МИ")).toBe("6.214 mi");
    expect(one("1 Кг В Г")).toBe("1,000 g");
  });

  it("also accepts `на` as a conversion keyword", () => {
    expect(one("1 кг на г")).toBe("1,000 g");
  });

  it("reads an unregistered Cyrillic word after a number as a transparent label", () => {
    // `яблок` ("apples") isn't a unit, so it's a plain label: 5 with no error.
    expect(gutter("5 яблок")).toEqual(["5"]);
    expect(evaluateDocument("5 яблок").errors).toEqual([]);
  });
});

describe("cyrillic — percentages", () => {
  it("applies a percentage with `от` (alias of `of`)", () => {
    expect(one("20% от 300")).toBe("60");
    expect(one("15% от 1 кг")).toBe("0.15 kg");
  });

  it("leaves prose containing `от` as text, not a calculation", () => {
    expect(gutter("письмо от друга")).toEqual([null]);
    expect(evaluateDocument("письмо от друга").errors).toEqual([]);
  });
});

describe("cyrillic — dates & durations", () => {
  it("resolves Cyrillic relative-date words", () => {
    expect(onAt("сегодня")).toBe("Jan 15, 2024");
    expect(onAt("завтра")).toBe("Jan 16, 2024");
    expect(onAt("вчера")).toBe("Jan 14, 2024");
    expect(onAt("сейчас")).toBe("Jan 15, 2024");
  });

  it("adds Cyrillic durations to a Cyrillic date", () => {
    expect(onAt("сегодня + 3 дня")).toBe("Jan 18, 2024");
    expect(onAt("сегодня + 2 недели")).toBe("Jan 29, 2024");
    expect(onAt("завтра - 1 неделя")).toBe("Jan 9, 2024");
  });

  it("renders and adds bare Cyrillic durations", () => {
    expect(onAt("3 дня")).toBe("3 days");
    expect(onAt("3 дня + 4 дня")).toBe("7 days");
  });

  it("converts durations into a prepositional-plural target (в неделях/годах)", () => {
    expect(one("90 дней в неделях")).toBe("12.857 weeks");
    expect(one("24 месяца в годах")).toBe("2 years");
  });
});

describe("cyrillic — functions", () => {
  it("resolves Cyrillic function aliases", () => {
    expect(one("округлить(3.7)")).toBe("4");
    expect(one("округл(3.2)")).toBe("3");
    expect(one("корень(16)")).toBe("4");
    expect(one("модуль(-5)")).toBe("5");
    expect(one("минимум(3, 9, 2)")).toBe("2");
    expect(one("максимум(3, 9, 2)")).toBe("9");
    expect(onAt("дата(2024, 1, 15)")).toBe("Jan 15, 2024");
  });

  it("`мин`/`макс` resolve as the short function names too", () => {
    expect(one("мин(3, 9, 2)")).toBe("2");
    expect(one("макс(3, 9, 2)")).toBe("9");
  });

  it("`мин` as a function (in call position) and as the minute unit never collide", () => {
    // Different syntactic contexts → different registries, no ambiguity.
    expect(one("мин(8, 3)")).toBe("3"); // call → min function
    expect(one("10 мин")).toBe("10 min"); // <number> unit → minute quantity
    expect(one("10 мин в ч")).toBe("0.167 h"); // ...and it converts as a unit
  });

  it("is case-insensitive for function names", () => {
    expect(one("КОРЕНЬ(16)")).toBe("4");
  });
});

describe("cyrillic — currencies", () => {
  // Units per 1 USD (table convention). Round numbers so conversions are exact.
  const WORLD: ExchangeRates = { USD: 1, KZT: 500, RUB: 100, TRY: 40, CNY: 7, EUR: 2 };
  const at = (text: string) =>
    evaluateDocument(text, { rates: WORLD }).evaluations.map((e) => e?.text ?? null)[0];

  it("resolves Russian names for glyph currencies (₸ ₽ ₺ ¥ ₹ ₩ ฿)", () => {
    expect(at("5000 тенге")).toBe("₸5,000.00");
    expect(at("100 рублей")).toBe("₽100.00");
    expect(at("20 лир")).toBe("₺20.00");
    expect(at("1000 иен")).toBe("¥1,000.00");
    expect(at("50 рупий")).toBe("₹50.00");
    expect(at("500 вон")).toBe("₩500.00");
    expect(at("100 бат")).toBe("฿100.00");
  });

  it("resolves Russian names for code-only currencies (CNY/CHF/AED/…)", () => {
    expect(at("50 юаней")).toBe("CNY 50.00");
    expect(at("100 франков")).toBe("CHF 100.00");
    expect(at("20 дирхамов")).toBe("AED 20.00");
    expect(at("10 реалов")).toBe("BRL 10.00");
    expect(at("200 песо")).toBe("MXN 200.00");
    expect(at("40 крон")).toBe("SEK 40.00");
    expect(at("30 злотых")).toBe("PLN 30.00");
    expect(at("15 рандов")).toBe("ZAR 15.00");
  });

  it("resolves the `тг`/`кзт`/`руб` abbreviations and `баксы` slang", () => {
    expect(at("5000 тг")).toBe("₸5,000.00");
    expect(at("5000 кзт")).toBe("₸5,000.00");
    expect(at("100 руб")).toBe("₽100.00");
    expect(at("5 баксов")).toBe("$5.00");
  });

  it("resolves declensions of the same currency", () => {
    expect(at("1 доллар")).toBe("$1.00");
    expect(at("2 доллара")).toBe("$2.00");
    expect(at("5 долларов")).toBe("$5.00");
  });

  it("is case-insensitive", () => {
    expect(at("100 РУБЛЕЙ")).toBe("₽100.00");
    expect(at("5000 Тенге")).toBe("₸5,000.00");
  });

  it("converts between Cyrillic currencies with the Cyrillic keyword `в`", () => {
    // Combines a Cyrillic conversion keyword with Cyrillic currency names.
    expect(at("1000 тенге в доллары")).toBe("$2.00"); // 1000 / 500
    expect(at("5 долларов в рубли")).toBe("₽500.00"); // 5 * 100
    expect(at("1 доллар в тенге")).toBe("₸500.00");
    expect(at("400 рублей в доллары")).toBe("$4.00"); // 400 / 100
  });

  it("converts into a prepositional-plural currency target (в рублях/долларах)", () => {
    // The prepositional plural is how a conversion target reads in Russian
    // ("5 долларов в рублях"); the source still needs a currency to convert from.
    expect(at("5 долларов в рублях")).toBe("₽500.00"); // 5 * 100
    expect(at("1000 тенге в долларах")).toBe("$2.00"); // 1000 / 500
  });

  it("keeps `5 фунтов` a weight, not GBP (units win, like English `pounds`)", () => {
    // The Cyrillic mirror of the `pounds`-stays-a-weight collision.
    expect(evaluateDocument("5 фунтов в кг").evaluations[0]?.text).toBe("2.268 kg");
  });

  it("colours a Cyrillic currency `unit` and the conversion keyword `keyword`", () => {
    expect(roles("1000 тенге в доллары")).toEqual([
      { text: "1000", role: "number" },
      { text: "тенге", role: "unit" },
      { text: "в", role: "keyword" },
      { text: "доллары", role: "unit" },
    ]);
  });

  it("leaves prose containing a currency word as text (`вон` as interjection)", () => {
    // `вон` also means "there/out" in Russian; with no leading number it's prose.
    expect(gutter("вон там магазин")).toEqual([null]);
    expect(evaluateDocument("вон там магазин").errors).toEqual([]);
  });
});

describe("cyrillic — aggregates", () => {
  it("sums a block with `сумма`/`сум`/`итог`/`итого`", () => {
    expect(gutter("2 + 2\n10\nсумма")).toEqual(["4", "10", "14"]);
    expect(gutter("2 + 2\n10\nитого")).toEqual(["4", "10", "14"]);
  });

  it("averages with `среднее`/`сред`/`средн`", () => {
    expect(gutter("10\n20\n30\nсреднее")).toEqual(["10", "20", "30", "20"]);
    expect(gutter("10\n20\n30\nсред")).toEqual(["10", "20", "30", "20"]);
  });

  it("takes the previous line with `пред`/`предыдущее`/`прошлое`", () => {
    expect(gutter("10\n20\nпред")).toEqual(["10", "20", "20"]);
    expect(gutter("10\n20\nпрошлое")).toEqual(["10", "20", "20"]);
  });

  it("sums Cyrillic quantities like a chain of `+`", () => {
    expect(gutter("10 км\n5 м\nсумма")).toEqual(["10 km", "5 m", "10.005 km"]);
  });

  it("is case-insensitive and resolves inside a larger expression", () => {
    expect(gutter("10\n20\nСУММА * 2")).toEqual(["10", "20", "60"]);
  });

  it("a lone Cyrillic aggregate over an empty block stays prose", () => {
    const result = evaluateDocument("сумма");
    expect(result.evaluations).toEqual([null]);
    expect(result.errors).toEqual([]);
  });
});

describe("cyrillic — highlighting", () => {
  it("colours a magnitude word as a `unit`", () => {
    expect(roles("5 косарей")).toEqual([
      { text: "5", role: "number" },
      { text: "косарей", role: "unit" },
    ]);
  });

  it("colours Cyrillic units `unit` and the conversion keyword `keyword`", () => {
    expect(roles("100 км в ми")).toEqual([
      { text: "100", role: "number" },
      { text: "км", role: "unit" },
      { text: "в", role: "keyword" },
      { text: "ми", role: "unit" },
    ]);
  });

  it("colours a resolving Cyrillic aggregate `keyword`", () => {
    expect(roles("10\n20\nсумма")).toEqual([
      { text: "10", role: "number" },
      { text: "20", role: "number" },
      { text: "сумма", role: "keyword" },
    ]);
  });

  it("emits no spans for Cyrillic prose (so `в`/`от` in prose render plain)", () => {
    expect(roles("позвонить в банк")).toEqual([]);
    expect(roles("письмо от друга")).toEqual([]);
  });
});
