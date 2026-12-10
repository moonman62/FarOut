import { test } from "node:test";
import assert from "node:assert/strict";
import { successRead } from "../src/ledger.js";

const metrics = ({ n = 0, meanExcess = 0, hitRate = 0, ic = null, longMean = 0 } = {}) => ({
  cohorts: { 5: { n, mean_excess: meanExcess, hit_rate: hitRate, ic, ic_n: n } },
  books: { long: { n, mean_excess: longMean }, short: { n: 0, mean_excess: 0 } }
});

const strong = () => metrics({ n: 200, meanExcess: 0.004, hitRate: 0.56, ic: 0.08, longMean: 0.003 });

test("under sixty sessions the read is not due yet and the kill clock still runs", () => {
  const read = successRead(metrics(), { sessions: 12 });
  assert.equal(read.status, "not_due");
  assert.equal(read.due_in, 48);
  assert.equal(read.kill_in, 108);
  assert.equal(read.kill, "running");
  assert.equal(read.checks.length, 5);
});

test("a strong read at sixty sessions passes every pre-registered threshold", () => {
  const read = successRead(strong(), { sessions: 60 });
  assert.equal(read.status, "pass");
  assert.equal(read.kill, "running");
  assert.ok(read.checks.every((check) => check.pass));
});

test("a thin sample fails the cohort floor even when the means look good", () => {
  const read = successRead(metrics({ n: 149, meanExcess: 0.01, hitRate: 0.7, ic: 0.2, longMean: 0.01 }), { sessions: 60 });
  assert.equal(read.status, "fail");
  const cohorts = read.checks.find((check) => check.id === "cohorts");
  assert.equal(cohorts.pass, false);
  assert.equal(cohorts.value, 149);
});

test("a missing IC cannot pass and is not treated as zero", () => {
  const read = successRead(metrics({ n: 300, meanExcess: 0.01, hitRate: 0.7, ic: null, longMean: 0.01 }), { sessions: 60 });
  assert.equal(read.status, "fail");
  assert.equal(read.checks.find((check) => check.id === "ic").pass, false);
});

test("at 120 sessions with no positive read the verdict is kill", () => {
  const read = successRead(metrics({ n: 300, meanExcess: -0.002, hitRate: 0.44, ic: 0.01, longMean: -0.001 }), { sessions: 120 });
  assert.equal(read.status, "fail");
  assert.equal(read.kill, "kill");
  assert.equal(read.due_in, 0);
  assert.equal(read.kill_in, 0);
});

test("the thresholds are the ADR values, not a fitted guess", () => {
  const read = successRead(metrics(), { sessions: 0 });
  assert.equal(read.thresholds.min_cohorts, 150);
  assert.equal(read.thresholds.min_hit_rate, 0.52);
  assert.equal(read.thresholds.min_ic, 0.05);
  assert.equal(read.thresholds.sessions, 60);
  assert.equal(read.thresholds.kill_sessions, 120);
});
