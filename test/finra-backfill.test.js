// FINRA short-interest calibration backfill: the twelve-month cycle walk in settlement order, one
// cycle per resume point, a prior cycle made readable before it is compared, and no ledger or alert.
// The seam is `runBackfill` with a fake FINRA transport; `discover` is asserted for order and prior
// metadata. No network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { backfillWindow } from "../src/backfill.js";
import { cyclesInWindow } from "../src/finra.js";
import { runBackfill } from "../src/run-backfill.js";
import { finraSource } from "../src/sources/finra.js";

const OPEN = new Date("2026-12-13T18:00:00Z");
const SOURCE = "finra-short";
const noLog = () => {};
const addDays = (day, n) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const settlementBody = (settlement, current = 1000) => JSON.stringify([{  symbolCode: "TEST",
  issueName: "Test Co",
  settlementDate: settlement,
  currentShortPositionQuantity: current,
  previousShortPositionQuantity: Math.round(current / 2),
  averageDailyVolumeQuantity: 500_000,
  daysToCoverQuantity: 3
}]);

/** A fake transport serving a monotonically rising short position for every requested cycle. */
function fakeFinra({ failOnce = new Set(), failPermanent = new Set() } = {}) {
  const calls = [];
  let current = 1000;
  return {
    calls,
    async shortInterest({ settlementDate }) {
      calls.push(settlementDate);
      if (failPermanent.has(settlementDate)) {
        throw Object.assign(new Error(`HTTP 500 for ${settlementDate}`), { status: 500 });
      }
      if (failOnce.delete(settlementDate)) {
        throw Object.assign(new Error(`HTTP 500 for ${settlementDate}`), { status: 500 });
      }
      const body = settlementBody(settlementDate, current);
      current *= 2;
      return { bytes: Buffer.from(body, "utf8"), name: `${settlementDate}.json` };
    }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES('0000000001', 'TEST', 'Test Co', 'Nasdaq', 'committed', ?, ?)`).run(OPEN.toISOString(), OPEN.toISOString());
  return db;
}

const windowFor = (months) => backfillWindow(OPEN, { months });
const expectedSettlements = (months) => cyclesInWindow(windowFor(months)).map((cycle) => cycle.settlement_date);

function progressMap(entries = {}) {
  return (subject) => entries[subject] ?? null;
}

async function discoverPlan(db, transport, { months = 2, progress = {} } = {}) {
  return finraSource.discover({
    db, transport, progressFor: progressMap(progress), window: windowFor(months), now: OPEN, mode: "backfill"
  });
}

test("backfill discovery walks the window oldest first and carries the prior cycle, not just the cursor", async () => {
  const db = liveDb();
  try {
    const plan = await discoverPlan(db, fakeFinra(), { months: 12 });
    const settlements = plan.subjects.map((subject) => subject.subject);
    const expected = expectedSettlements(12);
    assert.ok(expected.length >= 20, `a twelve-month window has many cycles, got ${expected.length}`);
    assert.deepEqual(settlements, expected, "ascending settlement order, one subject per cycle");
    assert.equal(settlements[0], "2025-12-15");
    assert.equal(settlements.at(-1), "2026-11-30");

    const first = plan.subjects[0].groups[0].candidates[0];
    assert.equal(first.external_id, "2025-12-15");
    assert.ok(first.prior, "the oldest in-window cycle carries a prior seed");
    assert.equal(first.prior.external_id, "2025-11-28");
    assert.equal(first.prior.prior_only, true);
    assert.ok(first.prior.publication_date < windowFor(12).from.slice(0, 10), "the seed is outside the window");
    assert.equal(first.prior.settlement_date, "2025-11-28");
  } finally {
    db.close();
  }
});

test("a finished cycle is a finished subject and costs no candidates", async () => {
  const db = liveDb();
  try {
    const expected = expectedSettlements(12);
    const plan = await discoverPlan(db, fakeFinra(), {
      months: 12, progress: { [expected[0]]: { finished_at: OPEN.toISOString(), pages_done: 1 } }
    });
    const first = plan.subjects.find((subject) => subject.subject === expected[0]);
    assert.equal(first.finished, true);
    assert.deepEqual(first.groups, []);
  } finally {
    db.close();
  }
});

test("a real run stores calibration rows against the prior cycle, oldest first, with no alert or ledger", async () => {
  const db = liveDb();
  const calls = [];
  const transport = fakeFinra();
  const rawDir = mkdtempSync(join(tmpdir(), "farout-finra-backfill-"));
  try {
    const expected = expectedSettlements(2);
    const seed = "2026-09-30";
    const report = await runBackfill(db, {
      sources: [finraSource], transport, now: OPEN, rawDir, notesPath: null, months: 2, log: (line) => calls.push(line)
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.equal(transport.calls.length, expected.length + 1, "the out-of-window prior seed is fetched once");
    assert.equal(transport.calls[0], seed);
    assert.deepEqual(transport.calls.slice(1), expected, "then each in-window cycle in ascending order");

    const rows = db.prepare("SELECT * FROM signals ORDER BY settlement_date").all();
    assert.equal(rows.length, expected.length, "every in-window cycle compares against its predecessor");
    for (const row of rows) assert.equal(row.calibration, 1);
    assert.equal(rows[0].settlement_date, expected[0]);
    assert.match(rows[0].detail, new RegExp(`against the ${seed} cycle`));
    assert.equal(rows[0].source_id, SOURCE);
    assert.equal(rows[0].source_kind, "finra_short_interest");

    assert.equal(db.prepare("SELECT COUNT(*) n FROM alerts").get().n, 0, "calibration rows raise no alert");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_books").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors").get().n, 0, "the nightly cursor is untouched");

    for (const settlement of expected) {
      assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE source_id = ? AND cik = ?")
        .get(SOURCE, settlement)?.finished_at);
    }
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress WHERE cik = ?").get(seed).n, 0,
      "a prior seed is a prerequisite, not a subject");
    assert.equal(report.priors_refetched, 1);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("a calibration cycle prices its publication window before the store", async () => {
  const db = liveDb();
  const transport = fakeFinra();
  const priceCalls = [];
  const prices = {
    async getDailyBars(ticker, span = {}) {
      priceCalls.push({ ticker, ...span });
      const bars = [];
      for (let d = span.from; d <= span.to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
        const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
        if (weekday !== 0 && weekday !== 6) bars.push({ d, close: 100 });
      }
      return { ok: true, bars, events: [] };
    }
  };
  const rawDir = mkdtempSync(join(tmpdir(), "farout-finra-price-"));
  try {
    const report = await runBackfill(db, {
      sources: [finraSource], transport, prices, now: OPEN, rawDir, notesPath: null, months: 2, log: noLog
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    const first = expectedSettlements(2)[0];
    const publication = cyclesInWindow(windowFor(2)).find((cycle) => cycle.settlement_date === first).publication_date;
    const call = priceCalls.find((entry) => entry.ticker === "TEST" && entry.from === addDays(publication, -10));
    assert.ok(call, JSON.stringify(priceCalls.slice(0, 2)));
    assert.equal(call.to, addDays(publication, 40), "the horizon tail is requested");
    assert.ok(db.prepare("SELECT price_usd FROM signals WHERE settlement_date = ?").get(first).price_usd > 0);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("a backfill does not recount or clear a forward alert an earlier night stood on", async () => {
  const db = liveDb();
  const transport = fakeFinra();
  const rawDir = mkdtempSync(join(tmpdir(), "farout-finra-alert-"));
  try {
    const expected = expectedSettlements(1);
    const first = await runBackfill(db, {
      sources: [finraSource], transport, now: OPEN, rawDir, notesPath: null, months: 1, log: noLog
    });
    assert.equal(first.status, "ok", JSON.stringify(first.errors));
    const signal = db.prepare("SELECT id, publication_date FROM signals WHERE settlement_date = ?").get(expected[0]);
    const alert = db.prepare(`INSERT INTO alerts(ticker, signal_id, level, title, body, created_at, read_at, day, count)
      VALUES('TEST', ?, 'high', 'TEST: forward alert', '1 qualifying live signal.', ?, ?, ?, 1)`)
      .run(signal.id, OPEN.toISOString(), OPEN.toISOString(), signal.publication_date).lastInsertRowid;
    const before = db.prepare("SELECT * FROM alerts WHERE id = ?").get(alert);
    db.prepare("UPDATE backfill_progress SET pages_done = 0, finished_at = NULL WHERE source_id = ? AND cik = ?")
      .run(SOURCE, expected[1]);

    const second = await runBackfill(db, {
      sources: [finraSource], transport, now: OPEN, rawDir, notesPath: null, months: 1, log: noLog
    });
    assert.equal(second.status, "ok", JSON.stringify(second.errors));
    assert.deepEqual(db.prepare("SELECT * FROM alerts WHERE id = ?").get(alert), before,
      "the alert keeps its body, count and read state");
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("a bad cycle leaves its progress untouched, later cycles continue, and the next run resumes it", async () => {
  const db = liveDb();
  const expected = expectedSettlements(2);
  const failing = expected[1];
  const transport = fakeFinra({ failOnce: new Set([failing]) });
  const rawDir = mkdtempSync(join(tmpdir(), "farout-finra-resume-"));
  try {
    const first = await runBackfill(db, { sources: [finraSource], transport, now: OPEN, rawDir, notesPath: null, months: 2, log: noLog });
    assert.equal(first.status, "partial");
    assert.ok(first.errors.some((error) => error.message.includes(failing)), JSON.stringify(first.errors));
    const failedProgress = db.prepare("SELECT pages_done, filings_fetched, finished_at FROM backfill_progress WHERE cik = ?")
      .get(failing);
    assert.ok(failedProgress, "the cycle holds a resume row");
    assert.equal(failedProgress.pages_done, 0);
    assert.equal(failedProgress.filings_fetched, 0);
    assert.equal(failedProgress.finished_at, null, "the failed cycle is not finished");
    assert.equal(first.cycles_skipped, 0, "the failing cycle itself is an error, not a prior-skip");
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = ?").get(expected[2])?.finished_at,
      "the next cycle continued and stored");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, expected.length,
      "the failed cycle is retried as the next cycle's prior, and every print lands");

    transport.calls.length = 0;
    const second = await runBackfill(db, { sources: [finraSource], transport, now: OPEN, rawDir, notesPath: null, months: 2, log: noLog });
    assert.equal(second.status, "ok", JSON.stringify(second.errors));
    assert.deepEqual(transport.calls, [failing], "only the unfinished cycle is resumed");
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = ?").get(failing)?.finished_at);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, expected.length);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

/** Run a small window, then prune one prior's raw file and make the dependent cycle unfinished. */
async function prunedPrior(db, transport, rawDir, months = 1) {
  const expected = expectedSettlements(months);
  const report = await runBackfill(db, { sources: [finraSource], transport, now: OPEN, rawDir, notesPath: null, months, log: noLog });
  assert.equal(report.status, "ok", JSON.stringify(report.errors));
  const prior = expected[0];
  const dependent = expected[1];
  const inbox = db.prepare("SELECT raw_path FROM filings_inbox WHERE source_id = ? AND accession = ?").get(SOURCE, prior);
  unlinkSync(inbox.raw_path);
  db.prepare("UPDATE filings_inbox SET raw_pruned_at = ? WHERE source_id = ? AND accession = ?")
    .run(OPEN.toISOString(), SOURCE, prior);
  db.prepare("UPDATE signals SET raw_pruned_at = ? WHERE source_id = ? AND accession = ?")
    .run(OPEN.toISOString(), SOURCE, prior);
  db.prepare("UPDATE backfill_progress SET pages_done = 0, finished_at = NULL WHERE source_id = ? AND cik = ?")
    .run(SOURCE, dependent);
  transport.calls.length = 0;
  return { prior, dependent, inbox };
}

test("a pruned prior is re-fetched during backfill, so the comparison is not silently lost", async () => {
  const db = liveDb();
  const transport = fakeFinra();
  const rawDir = mkdtempSync(join(tmpdir(), "farout-finra-pruned-"));
  try {
    const { prior, dependent, inbox } = await prunedPrior(db, transport, rawDir);
    const report = await runBackfill(db, { sources: [finraSource], transport, now: OPEN, rawDir, notesPath: null, months: 1, log: noLog });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.deepEqual(transport.calls, [prior, dependent], "the pruned prior is fetched before the cycle");
    assert.equal(report.priors_refetched, 1);
    assert.ok(existsSync(inbox.raw_path), "the prior raw is stored again");
    assert.equal(db.prepare("SELECT raw_pruned_at FROM filings_inbox WHERE source_id = ? AND accession = ?")
      .get(SOURCE, prior).raw_pruned_at, null, "the prior is readable evidence again");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox WHERE source_id = ? AND accession = ?")
      .get(SOURCE, prior).n, 1, "the refetch is idempotent");
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = ?").get(dependent)?.finished_at);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("when the pruned prior cannot be re-fetched the cycle is skipped with a reason and later work continues", async () => {
  const db = liveDb();
  const transport = fakeFinra();
  const rawDir = mkdtempSync(join(tmpdir(), "farout-finra-pruned-fail-"));
  try {
    const { prior, dependent, inbox } = await prunedPrior(db, transport, rawDir);
    transport.calls.length = 0;
    const failing = fakeFinra({ failPermanent: new Set([prior]) });
    const report = await runBackfill(db, { sources: [finraSource], transport: failing, now: OPEN, rawDir, notesPath: null, months: 1, log: noLog });
    assert.equal(report.status, "partial");
    assert.equal(report.cycles_skipped, 1);
    assert.deepEqual(failing.calls, [prior], "only the prior is attempted; the dependent cycle is skipped");
    const error = report.errors.find((item) => item.message.includes(dependent));
    assert.ok(error, JSON.stringify(report.errors));
    assert.match(error.message, /prior/i);
    assert.match(error.message, /unavailable/i);
    assert.match(error.message, /skipped/i);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress WHERE cik = ? AND finished_at IS NOT NULL")
      .get(dependent).n, 0, "the skipped cycle is not finished");
    assert.equal(db.prepare("SELECT pages_done FROM backfill_progress WHERE cik = ?").get(dependent).pages_done, 0,
      "the skipped cycle keeps its resume counters");
    assert.equal(existsSync(inbox.raw_path), false);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("a dry run counts the cycles without fetching or writing progress", async () => {
  const db = liveDb();
  const transport = fakeFinra();
  try {
    const report = await runBackfill(db, {
      sources: [finraSource], transport, now: OPEN, dryRun: true, rawDir: null, notesPath: null, log: noLog, months: 2
    });
    assert.equal(report.status, "ok");
    assert.equal(report.dry_run, true);
    assert.equal(report.would_fetch.length, expectedSettlements(2).length);
    assert.equal(report.priors_refetched, 0);
    assert.deepEqual(transport.calls, [], "nothing is fetched");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress").get().n, 0);
        assert.equal(db.prepare("SELECT dry_run FROM backfill_runs").get().dry_run, 1);
  } finally {
    db.close();
  }
});
