// Cohort maths and the two root series. A percentile is empirical by construction, so its edges are
// worth pinning: interpolation, order independence, and the empty-set throw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";
import { netShare, percentile, surgeRatio } from "../src/cohort.js";
import {
  cotHistory, cotObservation, latestCotReport, newestOpenInterest, openInterestBefore, openInterestOn,
  upsertCotObservation, upsertOpenInterest
} from "../src/repo.js";

test("net share is signed toward short and unitless", () => {
  assert.equal(netShare(30, 70, 1000), -4);
  assert.equal(netShare(70, 30, 1000), 4);
  assert.equal(netShare(10, 10, 0), null);
});

test("a percentile interpolates, ignores order, and refuses an empty set", () => {
  assert.equal(percentile([10, 20, 30, 40, 50], 0.9), 46);
  assert.equal(percentile([50, 10, 40, 20, 30], 0.9), 46);
  assert.equal(percentile([7], 0.9), 7);
  assert.throws(() => percentile([], 0.9), /at least one value/);
  assert.throws(() => percentile([1], 1.5), /between 0 and 1/);
});

test("a surge needs both the rise and a base thick enough to mean something", () => {
  assert.ok(surgeRatio(26_000, 20_000, 20_000) > 0.25);
  assert.equal(surgeRatio(24_000, 20_000, 20_000) < 0.25, true);
  assert.equal(surgeRatio(15_000, 14_000, 20_000), null, "under the base floor");
  assert.equal(surgeRatio(30_000, 0, 20_000), null);
});

test("observations and open interest round-trip, newest report wins, history is oldest first", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertCotObservation(db, "GC", "2026-12-01", "swap", { long: 100, short: 500, oi: 1000, units: "ounces" });
    upsertCotObservation(db, "GC", "2026-12-08", "swap", { long: 120, short: 520, oi: 1100, units: "ounces" });
    upsertCotObservation(db, "GC", "2026-12-08", "swap", { long: 121, short: 521, oi: 1100, units: "ounces" });
    assert.equal(cotObservation(db, "GC", "2026-12-08").swap.long, 121, "a rerun overwrites the same key");
    assert.equal(latestCotReport(db, "GC"), "2026-12-08");
    assert.deepEqual(cotHistory(db, "GC", "swap", { since: "2026-01-01" }).map((row) => row.report_date), ["2026-12-01", "2026-12-08"]);

    upsertOpenInterest(db, "GC", "2026-12-01", 5000);
    upsertOpenInterest(db, "GC", "2026-12-08", 6000);
    assert.equal(openInterestOn(db, "GC", "2026-12-08"), 6000);
    assert.equal(openInterestOn(db, "GC", "2026-12-04"), 5000, "a day between prints reads the last print");
    assert.deepEqual(openInterestBefore(db, "GC", "2026-12-08", 1), { d: "2026-12-01", oi: 5000 });
    assert.deepEqual(newestOpenInterest(db), [{ root: "GC", d: "2026-12-08" }]);
  } finally {
    db.close();
  }
});

test("an older database gains both tables on open", () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-cohort-"));
  const path = join(dir, "old.db");
  try {
    const legacy = new DatabaseSync(path);
    legacy.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    legacy.close();
    const db = openDb(path, { mode: "live" });
    try {
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
      assert.ok(tables.has("cot_observation"));
      assert.ok(tables.has("metal_open_interest"));
    } finally {
      db.close();
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows may hold the WAL briefly */ }
  }
});
