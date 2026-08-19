import { describe, expect, it } from "vitest";

import { createNotebookSession, evaluateDocument, type EvaluationContext } from "../index.js";

// A fixed instant so injected-`now` documents are reproducible (15 Jan 2024 UTC).
const NOW = Date.UTC(2024, 0, 15);
const CTX: EvaluationContext = { now: NOW, rates: { USD: 1, EUR: 2, GBP: 4 } };

// Drives a session through a sequence of texts, asserting after every step that
// the incremental result deep-equals a fresh full fold. This is the core Part B
// property: the cache is an optimisation, never a behaviour change.
const expectMatchesFull = (texts: string[], ctx: EvaluationContext = CTX) => {
  const session = createNotebookSession(ctx);
  for (const text of texts) {
    expect(session.update(text)).toEqual(evaluateDocument(text, ctx));
  }
};

describe("createNotebookSession — equivalence to a full fold", () => {
  it("matches the first time, with no prior state", () => {
    expectMatchesFull(["a = 1\nb = a + 2\nb * 10"]);
  });

  it("matches after an edit on the FIRST line (env below must re-fold)", () => {
    expectMatchesFull(["x = 1\ny = x + 1\ny * 2", "x = 100\ny = x + 1\ny * 2"]);
  });

  it("matches after an edit on a MIDDLE line", () => {
    expectMatchesFull(["x = 1\ny = x + 1\nz = y + 1", "x = 1\ny = x + 5\nz = y + 1"]);
  });

  it("matches after an edit on the LAST line", () => {
    expectMatchesFull(["x = 1\ny = 2\nx + y", "x = 1\ny = 2\nx - y"]);
  });

  it("matches when INSERTING a line in the middle", () => {
    expectMatchesFull(["a = 1\nb = a + 1", "a = 1\nmid = a * 10\nb = a + 1"]);
  });

  it("matches when DELETING a line", () => {
    expectMatchesFull(["a = 1\nb = 2\nc = a + b", "a = 1\nc = a + b"]);
  });

  it("matches when a line stops/starts being prose", () => {
    expectMatchesFull(["note to self\n5 km", "note to self = 3\n5 km", "lorem\n5 km"]);
  });

  it("matches when the document shrinks to empty and grows again", () => {
    expectMatchesFull(["a = 1\nb = 2", "", "a = 1", "a = 1\nb = 2\nc = a + b"]);
  });

  it("threads injected now + rates through the cache", () => {
    expectMatchesFull(["today + 3 days", "today + 3 days\n$10 in eur", "tomorrow\n$10 in eur"]);
  });

  it("re-folds references below a changed definition (scope, not just text)", () => {
    // Line 0 changes; lines 1–2 are textually identical but depend on it, so the
    // incremental fold must recompute them — proven by matching the full fold.
    expectMatchesFull(["k = 2\nuse = k * 3\nuse + 1", "k = 9\nuse = k * 3\nuse + 1"]);
  });

  // Aggregates add a dependency on the prior lines' VALUES (the block), not just
  // the env, so the session must resume the block accumulator at the edit point.
  // Each case below changes the block above a textually-unchanged aggregate line.
  it("re-folds a `sum` when a value ABOVE it changes (block dep, not just text)", () => {
    expectMatchesFull(["10\n20\nsum", "100\n20\nsum"]);
  });

  it("re-folds aggregates when a blank line is inserted/removed (block reset moves)", () => {
    // Inserting a blank splits the block, so the `sum` total changes even though
    // its own line is identical; removing it merges the blocks back.
    expectMatchesFull(["10\n20\nsum", "10\n\n20\nsum", "10\n20\nsum"]);
  });

  it("re-folds when a line above turns into / out of a shadowing assignment", () => {
    // `20` → `sum = 5` flips line 2 below from the running total to the variable.
    expectMatchesFull(["10\n20\nsum", "10\nsum = 5\nsum"]);
  });

  it("threads the block through prose/comment lines (they don't reset it)", () => {
    expectMatchesFull(["10\n# note\n20\nsum", "10\nnote to self\n20\nprev", "10\n\n20\nsum"]);
  });
});

describe("createNotebookSession — short-circuits above the edit", () => {
  it("returns the SAME LineResult objects for the unchanged prefix", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("a = 1\nb = 2\nc = 3\nd = 4");
    const after = session.update("a = 1\nb = 2\nc = 30\nd = 4");

    // Lines above the edit (index 2) are reused verbatim — identical references,
    // which a fresh fold could never produce. This proves the fold short-circuited.
    expect(after.lines[0]).toBe(before.lines[0]);
    expect(after.lines[1]).toBe(before.lines[1]);
    // The edited line is a fresh object. Line 3 ("d = 4") is too — even though its
    // source is unchanged, the edit CHANGED c's value (3 → 30), so the env above
    // line 3 no longer matches the cache and suffix convergence correctly declines
    // to splice it. (When a same-source tail line's env DOES re-converge it is
    // reused verbatim — see the "suffix reuse (convergence)" suite below.)
    expect(after.lines[2]).not.toBe(before.lines[2]);
    expect(after.lines[3]).not.toBe(before.lines[3]);
  });

  it("reuses the entire document on a no-op update", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("x = 1\ny = x + 1\ny * 2");
    const after = session.update("x = 1\ny = x + 1\ny * 2");
    after.lines.forEach((line, i) => expect(line).toBe(before.lines[i]));
  });

  it("reuses the prefix; re-folds below when the edit changes a downstream value", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("p = 1\nq = 2\nr = 3\ns = 4\nt = 5");
    const after = session.update("p = 1\nq = 2\nr = 999\ns = 4\nt = 5");

    // Only p, q (the prefix) are reused. s and t are source-identical, but the
    // edit changed r's value (3 → 999), so the env above them never re-converges
    // to the cache — suffix convergence declines and they re-fold as fresh objects.
    const reused = after.lines.filter((line, i) => line === before.lines[i]).length;
    expect(reused).toBe(2);
  });

  it("re-folds a textually-identical `sum` when the block above it changes (block check is load-bearing)", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("10\n20\nsum");
    const after = session.update("100\n20\nsum");

    // Line 2's source ("sum") is unchanged AND the env above it is unchanged (no
    // variables), so ONLY the block-accumulator convergence check keeps this
    // correct: the block above `sum` changed (10 → 100), so it must re-fold to the
    // new running total. Were `blocksEqual` dropped from the convergence guard,
    // the stale "30" would be wrongly spliced back.
    expect(after.lines[2]).not.toBe(before.lines[2]);
    expect(before.evaluations[2]?.text).toBe("30");
    expect(after.evaluations[2]?.text).toBe("120");
  });
});

describe("createNotebookSession — suffix reuse (convergence)", () => {
  it("splices the suffix verbatim after a prose-only edit", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("a = 1\nnote to self\nb = a + 1");
    const after = session.update("a = 1\nreminder to self\nb = a + 1");

    // The edited middle line is prose: it contributes nothing to the env or the
    // block, so the fold re-converges the instant it's folded and the line below
    // is reused verbatim (identical reference), NOT re-folded like it was pre-suffix.
    expect(after.lines[2]).toBe(before.lines[2]);
    expect(after).toEqual(evaluateDocument("a = 1\nreminder to self\nb = a + 1", CTX));
  });

  it("splices the suffix when an edited assignment keeps its value (r = 3 → r = 2 + 1)", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("r = 3\nx = r + 1\nx * 2");
    const after = session.update("r = 2 + 1\nx = r + 1\nx * 2");

    // r's definition changed but still evaluates to 3, so the env re-converges at
    // line 1 and the entire suffix (x's definition + the calc) is spliced back
    // verbatim — the core within-line-edit win. Line 0 itself is a fresh object.
    expect(after.lines[0]).not.toBe(before.lines[0]);
    expect(after.lines[1]).toBe(before.lines[1]);
    expect(after.lines[2]).toBe(before.lines[2]);
    expect(after.evaluations[2]?.text).toBe("8");
  });

  it("does NOT splice when a block contribution changes", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("5\n10\nsum");
    const after = session.update("7\n10\nsum");

    // `sum`'s source is identical and the env is unchanged, but line 0 feeds the
    // block it totals, so the block-convergence check forces a re-fold.
    expect(after.lines[2]).not.toBe(before.lines[2]);
    expect(after.evaluations[2]?.text).toBe("17");
  });

  it("never splices across a SECOND edit inside the tail (the i >= tailStart guard)", () => {
    const session = createNotebookSession(CTX);
    session.update("m = 1\nm = 9\nkeep = 1\ntail = 5");
    const after = session.update("m = 2\nm = 9\nkeep = 1\ntail = 7");

    // Two edits: line 0 (m) and the last line (tail). Line 1 re-assigns m = 9, so
    // the env re-converges to the cache right after it — but because the LAST line
    // also changed, `tailStart` sits past it and the guard blocks the early splice
    // that would otherwise wrongly reuse the stale "tail = 5". The new value lands.
    expect(after.evaluations[3]?.text).toBe("7");
    expect(after).toEqual(evaluateDocument("m = 2\nm = 9\nkeep = 1\ntail = 7", CTX));
  });

  it("re-folds an aggregate whose block changed even as the line count grows", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("a = 1\nb = 2\nsum");
    const after = session.update("a = 1\nx = 5\nb = 2\nsum");

    // Inserting `x = 5` grows the block `sum` totals, so even though its own source
    // is unchanged it must re-fold to the new running total — a fresh instance, not
    // a spliced one. Line-count changes no longer disable reuse wholesale (Phase
    // 2.5); the block-convergence check is what correctly declines to splice here.
    expect(after.lines[3].source).toBe("sum");
    expect(after.lines[3]).not.toBe(before.lines[2]);
    expect(after.evaluations[3]?.text).toBe("8");
    expect(after).toEqual(evaluateDocument("a = 1\nx = 5\nb = 2\nsum", CTX));
  });

  it("reuses the unchanged LineResult instances below an insert at the top (Phase 2.5)", () => {
    const session = createNotebookSession(CTX);
    const before = session.update("a = 1\nb = a + 1\na + b");
    const after = session.update("\na = 1\nb = a + 1\na + b"); // insert a blank line at the very top

    // The core insert/delete win: the inserted blank defines nothing, so the fold
    // converges immediately after it and the three original lines splice back
    // verbatim — the SAME instances, now shifted down by one index. Keyed on the
    // stable ids (below), React keeps their native nodes and only mounts the blank.
    expect(after.lines[1]).toBe(before.lines[0]);
    expect(after.lines[2]).toBe(before.lines[1]);
    expect(after.lines[3]).toBe(before.lines[2]);
    expect(after).toEqual(evaluateDocument("\na = 1\nb = a + 1\na + b", CTX));
  });

  it("stable ids: unchanged lines keep their id across an insert; only the new line's is fresh", () => {
    const session = createNotebookSession(CTX);
    session.update("a = 1\nb = a + 1\na + b");
    const before = session.ids();
    session.update("\na = 1\nb = a + 1\na + b"); // insert a blank at the top
    const after = session.ids();

    // The three original lines carry their original ids, shifted to indices 1–3;
    // index 0 (the new blank) is the only fresh id. This is what keys React off a
    // stable identity so a top insert re-renders one row, not the whole document.
    expect(after.slice(1)).toEqual(before);
    expect(after[0]).not.toBe(before[0]);
    expect(new Set(after).size).toBe(after.length); // ids stay unique
  });

  it("stable ids: an in-place edit keeps the line's id (row updates, not remounts)", () => {
    const session = createNotebookSession(CTX);
    session.update("a = 1\nb = 2\nc = 3");
    const before = session.ids();
    session.update("a = 1\nb = 20\nc = 3"); // edit the middle line in place
    const after = session.ids();

    // No line count change and no shift: every id is preserved, including the
    // edited line's — React updates that row's props rather than remounting it.
    expect(after).toEqual(before);
  });
});

// A small deterministic PRNG (mulberry32) so the "random edits" battery is
// reproducible across runs — no Math.random in the assertion path.
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A varied line pool: assignments, references, calcs, conversions, dates, money,
// aggregates, prose, comments, and blanks — so edits exercise scope, the block
// accumulator (forming + resetting), prose-awareness, and every value kind.
const LINE_POOL = [
  "a = 1",
  "b = a + 2",
  "c = a * b",
  "a + b + c",
  "10 km + 5 m in mi",
  "round(3.7)",
  "$50 + 20%",
  "today + 3 days",
  "tomorrow",
  "20% of 300",
  "note to self",
  "5 apples",
  "lorem",
  "",
  "", // blanks are weighted up so blocks reset often, exercising aggregate boundaries
  "x = y + 1", // undefined ref unless y is defined above
  "y = 7",
  "pi * 2",
  "sum", // aggregates over whatever block precedes them — value-dependent edits
  "total",
  "average",
  "prev",
  "sum = 5", // a shadowing assignment
  "# a comment", // contributes nothing, but does NOT reset the block
];

describe("createNotebookSession — random edits at random lines deep-equal a full fold", () => {
  it("survives 400 random single-line edits/inserts/deletes", () => {
    const rand = mulberry32(0x5eed);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];

    const session = createNotebookSession(CTX);
    let lines = ["a = 1", "b = a + 1", "a + b"];
    session.update(lines.join("\n"));

    for (let step = 0; step < 400; step++) {
      const op = rand();
      const at = Math.floor(rand() * lines.length);
      if (op < 0.5 || lines.length === 0) {
        lines[at] = pick(LINE_POOL); // replace
      } else if (op < 0.75) {
        lines.splice(at, 0, pick(LINE_POOL)); // insert
      } else if (lines.length > 1) {
        lines.splice(at, 1); // delete
      } else {
        lines[0] = pick(LINE_POOL);
      }

      const text = lines.join("\n");
      expect(session.update(text)).toEqual(evaluateDocument(text, CTX));
    }
  });
});
