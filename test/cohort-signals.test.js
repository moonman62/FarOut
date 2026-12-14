// The cohort classifier: the observation floor, the percentile line, and the surge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyCohort } from "../src/cohort-signals.js";

// A history row is the category book itself. Dealers hold the short side, managed money the long.
const build = (n, share, category = "swap") => Array.from({ length: n }, (_, index) => ({
  oi: 1000,
  ...(category === "m_money"
    ? { long: 500 + share * 10, short: 500 - share * 10 }
    : { long: 500 - share * 10, short: 500 + share * 10 }),
  d: `2026-01-${String((index % 28) + 1).padStart(2, "0")}`
}));

const row = (swapLong, swapShort) => ({ oi: 1000, categories: { swap: { long: swapLong, short: swapShort } } });

test("under the floor nothing fires and every leg is held", () => {
  const result = classifyCohort({ row: row(100, 900), histories: { swap: build(99, 10) } });
  assert.equal(result.facts.length, 0);
  assert.equal(result.held, 1, "the swap leg is held; the money leg has no book in this row");
});

test("at the percentile the leg fires and carries a ratio", () => {
  // A flat 10% history puts the 90th percentile at 10; a 20% share is twice the line.
  const result = classifyCohort({ row: row(100, 900), histories: { swap: build(100, 10) } });
  const fact = result.facts.find((entry) => entry.kind === "dealer_net_short_extreme");
  assert.ok(fact, "a share well above the line fires");
  assert.ok(fact.ratio > 1);
  assert.ok(fact.strength >= 2);
});

test("a share below the line fires nothing", () => {
  const result = classifyCohort({ row: row(500, 500), histories: { swap: build(100, 10) } });
  assert.equal(result.facts.some((fact) => fact.kind === "dealer_net_short_extreme"), false);
});

test("the surge needs the ratio, the base floor and the observation floor", () => {
  const base = { ...row(100, 900), oi: 26_000 };
  const fired = classifyCohort({ row: base, histories: { swap: build(100, 10) }, priorOi: { oi: 20_000 } });
  assert.ok(fired.facts.some((fact) => fact.kind === "open_interest_surge"));

  const thin = classifyCohort({ row: { ...row(100, 900), oi: 15_000 }, histories: { swap: build(100, 10) }, priorOi: { oi: 10_000 } });
  assert.equal(thin.facts.some((fact) => fact.kind === "open_interest_surge"), false, "10,000 is under the base floor");

  const young = classifyCohort({ row: base, histories: { swap: build(12, 10) }, priorOi: { oi: 20_000 } });
  assert.equal(young.facts.some((fact) => fact.kind === "open_interest_surge"), false, "twelve weeks cannot judge a four-week change");
});

test("a held leg does not stop the other leg from firing", () => {
  const result = classifyCohort({
    row: { oi: 1000, categories: { swap: { long: 100, short: 900 }, m_money: { long: 900, short: 100 } } },
    histories: { swap: build(100, 10), m_money: build(100, 10, "m_money") }
  });
  assert.deepEqual(result.facts.map((fact) => fact.kind).sort(),
    ["dealer_net_short_extreme", "managed_money_net_long_extreme"]);
});
