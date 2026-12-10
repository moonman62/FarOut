import { test } from "node:test";
import assert from "node:assert/strict";
import { successRead } from "../src/ledger-read.js";
import { LEDGER_SUCCESS } from "../src/config.js";

const metrics = ({ n = 0, meanExcess = 0, hitRate = 0, ic = null, longMean = 0, shortMean = 0 } = {}) => {
  const long = { n, mean_excess: longMean };
  const short = { n, mean_excess: shortMean };
  const total = long.n + short.n;
  return {
    cohorts: { 5: { n, mean_excess: meanExcess, hit_rate: hitRate, ic, ic_n: n } },
    books: {
      long,
      short,
      combined: { n: total, mean_excess: total ? (long.mean_excess * long.n + short.mean_excess * short.n) / total : 0 }
    }
  };
};

const strong = () => metrics({ n: 200, meanExcess: 0.004, hitRate: 0.56, ic: 0.08, longMean: 0.003 });
const row = (read, id) => read.thresholds.find((threshold) => threshold.id === id);

test("under sixty sessions the read is not due yet and the kill clock still runs", () => {
  const read = successRead(metrics(), 12);
  assert.equal(read.status, "pending");
  assert.equal(read.remaining_days, 48);
  assert.equal(read.elapsed_days, 12);
  assert.equal(read.thresholds.length, 5);
});

test("a strong read at sixty sessions passes every pre-registered threshold", () => {
  const read = successRead(strong(), 60);
  assert.equal(read.status, "pass");
  assert.ok(read.thresholds.every((threshold) => threshold.met));
});

test("a thin sample fails the cohort floor even when the means look good", () => {
  const read = successRead(metrics({ n: 149, meanExcess: 0.01, hitRate: 0.7, ic: 0.2, longMean: 0.01 }), 60);
  assert.equal(read.status, "miss");
  const cohorts = row(read, "cohorts");
  assert.equal(cohorts.met, false);
  assert.equal(cohorts.value, 149);
});

test("a missing IC cannot pass and is not treated as zero", () => {
  const read = successRead(metrics({ n: 300, meanExcess: 0.01, hitRate: 0.7, ic: null, longMean: 0.01 }), 60);
  assert.equal(read.status, "miss");
  assert.equal(row(read, "ic").met, false);
});

test("the portfolio criterion reads the combined books, once", () => {
  const read = successRead(metrics({ n: 300, meanExcess: 0.01, hitRate: 0.7, ic: 0.2, longMean: -0.01, shortMean: 0.03 }), 60);
  const portfolio = row(read, "portfolio_excess");
  assert.equal(portfolio.met, true);
  assert.ok(Math.abs(portfolio.value - 0.01) < 1e-12);
  assert.equal(read.status, "pass");
});

test("a threshold reads the cohort of its own horizon, not always the five-day one", () => {
  const metric = metrics({ n: 200, meanExcess: 0.001, hitRate: 0.56, ic: 0.08, longMean: 0.001 });
  metric.cohorts[20] = { n: 200, mean_excess: 0.01, hit_rate: 0.61, ic: 0.1, ic_n: 200 };
  LEDGER_SUCCESS.thresholds.push({
    id: "hit_rate_20", label: "Hit rate (20-day)", unit: "ratio", target: 0.52, comparator: ">=",
    metric: "hit_rate", horizon: 20
  });
  try {
    const read = successRead(metric, 60);
    const extra = read.thresholds.at(-1);
    assert.equal(extra.value, 0.61);
    assert.equal(extra.met, true);
  } finally {
    LEDGER_SUCCESS.thresholds.pop();
  }
});

test("the thresholds are the ADR values, not a fitted guess", () => {
  const read = successRead(metrics(), 0);
  const target = (id) => row(read, id).target;
  assert.equal(target("cohorts"), 150);
  assert.equal(target("hit_rate"), 0.52);
  assert.equal(target("ic"), 0.05);
  assert.equal(read.window_days, 60);
  assert.equal(read.read_at_days, 60);
  assert.equal(read.remaining_days, 60);
});
