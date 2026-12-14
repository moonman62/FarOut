// The ledger read surface through the HTTP seam. Rows are stored exactly as the ledger engine
// writes them; assertions are about payload labels, thresholds and the pre-registered verdict.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

const DAY = "2026-12-10";
const NOW = new Date(`${DAY}T22:00:00.000Z`);
const STAMP = NOW.toISOString();

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function call(base, path) {
  const res = await fetch(`${base}${path}`, { headers: { "X-API-Key": currentKey() } });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

async function stop(server, db) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
}

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

test("an empty live ledger answers zeroed, pending and never divides by zero", async () => {
  const db = liveDb();
  const { server, base } = await serve(db);
  try {
    const res = await call(base, "/api/v1/ledger");
    assert.equal(res.status, 200);
    assert.equal(res.json.source, "live");
    assert.equal(res.json.demo, false);
    assert.equal(res.json.as_of, null);
    assert.equal(res.json.paper, true);
    assert.equal(res.json.equal_weight, true);
    assert.equal(res.json.available, true);
    assert.equal(res.json.empty, true);
    assert.equal(res.json.rules_version, "ledger-1");

    assert.equal(res.json.counts.days, 0);
    assert.equal(res.json.counts.cohorts.closed, 0);
    assert.equal(res.json.counts.positions.open, 0);
    assert.equal(res.json.counts.corrections, 0);
    assert.deepEqual(res.json.counts.unpriced.items, []);

    // Every horizon is present with zeroed, finite metrics: no NaN from an empty day axis.
    for (const horizon of [5, 20]) {
      const metric = res.json.metrics.cohorts[horizon];
      assert.equal(metric.n, 0);
      assert.equal(metric.mean_excess, 0);
      assert.equal(metric.hit_rate, 0);
      assert.equal(metric.ic, null);
      assert.equal(metric.ic_n, 0);
      assert.equal(metric.thin, true);
    }
    for (const side of ["long", "short"]) {
      const metric = res.json.metrics.books[side];
      assert.equal(metric.n, 0);
      assert.equal(metric.drawdown, 0);
      assert.equal(metric.days, 0);
      assert.equal(metric.drawdown_thin, true);
      assert.ok(Number.isFinite(metric.drawdown));
    }

    assert.equal(res.json.success_read.window_days, 60);
    assert.equal(res.json.success_read.elapsed_days, 0);
    assert.equal(res.json.success_read.ready, false);
    assert.equal(res.json.success_read.status, "pending");
    assert.equal(res.json.success_read.thresholds.length, 5);
    assert.deepEqual(res.json.success_read.thresholds.map((t) => t.id),
      ["cohorts", "mean_excess", "hit_rate", "ic", "portfolio_excess"]);
    for (const threshold of res.json.success_read.thresholds) {
      assert.equal(threshold.met, false);
      assert.equal(threshold.thin, true);
    }

    assert.deepEqual(res.json.kill_clock, {
      limit_days: 120, elapsed_days: 0, days_remaining: 120, reached: false,
      started_on: null, triggered: false
    });

    const books = await call(base, "/api/v1/ledger/books");
    assert.equal(books.status, 200);
    assert.equal(books.json.source, "live");
    assert.deepEqual(books.json.books, []);

    const cohorts = await call(base, "/api/v1/ledger/cohorts");
    assert.equal(cohorts.status, 200);
    assert.deepEqual(cohorts.json.cohorts, []);
  } finally {
    await stop(server, db);
  }
});

/** Three ledger days, so the success window and kill clock have a real axis to count. */
function ledgerDays(db, days = [DAY, "2026-12-11", "2026-12-14"]) {
  for (const day of days) {
    db.prepare("INSERT INTO ledger_days(d, created_at, rules_version) VALUES(?,?,'ledger-1')")
      .run(day, STAMP);
  }
}

function addClosedCohort(db, {
  ticker, aix, excess, horizon = 5, superseded = null, unpriced = null, rules = "ledger-1"
}) {
  db.prepare(`INSERT INTO cohorts(row_key, ticker, direction, kind, observed_at, entry_date,
    entry_close, horizon_days, exit_date, exit_close, state, created_at, aix, excess_return,
    rules_version, unpriced_reason, superseded_at, superseded_by)
    VALUES(?,?,'bullish','open_market_buy',?,?,100,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(`rk-${ticker}-${horizon}-${superseded ? "s" : unpriced ? "u" : "c"}`, ticker, DAY, DAY,
      horizon, "2026-12-18", superseded || unpriced ? null : 110,
      unpriced ? "unpriced" : "closed", STAMP, aix,
      unpriced ? null : excess, rules, unpriced, superseded, superseded ? "acc-new" : null);
}

function addBook(db, side, day = DAY) {
  db.prepare("INSERT INTO paper_books(d, side, rules_version, notional, created_at) VALUES(?,?,'ledger-1',100000,?)")
    .run(day, side, STAMP);
  return db.prepare("SELECT id FROM paper_books WHERE d = ? AND side = ?").get(day, side).id;
}

function addPosition(db, bookId, {
  ticker, excess = null, state = "closed", unpriced = null, superseded = null
}) {
  db.prepare(`INSERT INTO paper_positions(book_id, ticker, rank, aix, direction, entry_date,
    entry_close, horizon_days, exit_date, exit_close, state, created_at, excess_return,
    rules_version, unpriced_reason, superseded_at, superseded_by)
    VALUES(?,?,1,70,'bullish',?,100,5,?,?,?,?,?,'ledger-1',?,?,?)`)
    .run(bookId, ticker, DAY, "2026-12-18", state === "closed" ? 108 : null, state, STAMP,
      excess, unpriced, superseded, superseded ? "acc-new" : null);
}

test("a populated ledger wraps metrics with five progressed thresholds, thin labels and a kill clock", async () => {
  const db = liveDb();
  ledgerDays(db);
  // Four plain closed cohorts plus one superseded: corrections do not erase a recorded outcome.
  addClosedCohort(db, { ticker: "AAA", aix: 70, excess: 0.10 });
  addClosedCohort(db, { ticker: "BBB", aix: 90, excess: 0.04 });
  addClosedCohort(db, { ticker: "CCC", aix: 60, excess: -0.02 });
  addClosedCohort(db, { ticker: "DDD", aix: 50, excess: 0.02 });
  addClosedCohort(db, { ticker: "EEE", aix: 80, excess: 0.06, superseded: "2026-12-15T00:00:00.000Z" });
  addClosedCohort(db, { ticker: "FFF", aix: 65, unpriced: "unpriced entry 2026-12-11" });

  const long = addBook(db, "long");
  const short = addBook(db, "short");
  addPosition(db, long, { ticker: "AAA", excess: 0.08 });
  addPosition(db, short, { ticker: "BBB", excess: -0.05 });
  addPosition(db, long, { ticker: "CCC", state: "unpriced", unpriced: "unpriced entry 2026-12-11" });

  db.prepare(`INSERT INTO ledger_events(at, kind, cohort_id, accession, superseded_by, note)
    VALUES(?,'cohort_superseded',1,'acc-old','acc-new','Source filing superseded.')`).run(STAMP);

  const { server, base } = await serve(db);
  try {
    const res = await call(base, "/api/v1/ledger");
    assert.equal(res.status, 200);
    assert.equal(res.json.empty, false);
    assert.equal(res.json.source, "live");
    assert.equal(res.json.demo, false);
    assert.equal(res.json.rules_version, "ledger-1");
    assert.equal(res.json.thin_sample, 30);

    assert.equal(res.json.counts.days, 3);
    assert.equal(res.json.counts.last_day, "2026-12-14");
    assert.equal(res.json.counts.cohorts.closed, 5);
    assert.equal(res.json.counts.cohorts.unpriced, 1);
    assert.equal(res.json.counts.positions.unpriced, 1);
    assert.equal(res.json.counts.corrections, 1);
    assert.equal(res.json.counts.unpriced.total, 2);
    assert.deepEqual(res.json.counts.unpriced.items, [
      { reason: "unpriced entry 2026-12-11", cohorts: 1, positions: 1 }
    ]);

    // The metrics are the engine's, wrapped with the sample sizes and thin labels.
    const five = res.json.metrics.cohorts[5];
    assert.equal(five.n, 5);
    assert.equal(five.ic_n, 5);
    assert.ok(Math.abs(five.mean_excess - 0.04) < 1e-9);
    assert.equal(five.hit_rate, 0.8);
    assert.ok(Math.abs(five.ic - 0.5) < 1e-9);
    assert.equal(five.thin, true);
    assert.equal(five.ic_thin, true);
    assert.equal(res.json.metrics.books.long.days, 3);
    assert.ok(Number.isFinite(res.json.metrics.books.long.drawdown));
    assert.equal(res.json.metrics.books.long.drawdown_thin, true);
    assert.deepEqual(res.json.metrics.books.combined,
      { n: 2, mean_excess: 0.015, thin: true });

    const read = res.json.success_read;
    assert.equal(read.elapsed_days, 3);
    assert.equal(read.remaining_days, 57);
    assert.equal(read.ready, false);
    assert.equal(read.status, "pending");
    assert.equal(read.met_count, 4);
    assert.deepEqual(read.thresholds.map((t) => [t.id, t.value, t.met, t.thin]), [
      ["cohorts", 5, false, true],
      ["mean_excess", 0.04, true, true],
      ["hit_rate", 0.8, true, true],
      ["ic", 0.5, true, true],
      ["portfolio_excess", 0.015, true, true]
    ]);
    assert.equal(read.thresholds[0].target, 150);
    assert.equal(read.thresholds[1].target, 0);
    assert.equal(read.thresholds[2].target, 0.52);
    assert.equal(read.thresholds[3].target, 0.05);

    assert.equal(res.json.kill_clock.elapsed_days, 3);
    assert.equal(res.json.kill_clock.days_remaining, 117);
    assert.equal(res.json.kill_clock.started_on, DAY);
    assert.equal(res.json.kill_clock.reached, false);
    assert.equal(res.json.kill_clock.triggered, false);

    assert.equal(res.json.corrections.length, 1);
    assert.equal(res.json.corrections[0].label, "Cohort superseded");
    assert.equal(res.json.corrections[0].accession, "acc-old");
  } finally {
    await stop(server, db);
  }
});

test("books keep long and short separate, equal weight, and label unpriced and superseded rows", async () => {
  const db = liveDb();
  const long = addBook(db, "long");
  const short = addBook(db, "short");
  addPosition(db, long, { ticker: "AAA", excess: 0.08 });
  addPosition(db, long, { ticker: "BBB", state: "unpriced", unpriced: "unpriced entry 2026-12-11" });
  addPosition(db, long, { ticker: "CCC", excess: 0.03, superseded: "2026-12-15T00:00:00.000Z" });
  addPosition(db, short, { ticker: "DDD", excess: -0.05 });

  const { server, base } = await serve(db);
  try {
    const all = await call(base, "/api/v1/ledger/books");
    assert.equal(all.status, 200);
    assert.equal(all.json.paper, true);
    assert.equal(all.json.equal_weight, true);
    assert.equal(all.json.rules_version, "ledger-1");
    assert.deepEqual(all.json.books.map((book) => book.side), ["long", "short"]);
    const longBook = all.json.books.find((book) => book.side === "long");
    assert.equal(longBook.equal_weight, true);
    assert.equal(longBook.notional, 100_000);
    assert.equal(longBook.slot_notional, 10_000);
    assert.deepEqual(longBook.positions.map((row) => [row.ticker, row.label]), [
      ["AAA", "closed"], ["BBB", "unpriced"], ["CCC", "superseded"]
    ]);
    assert.equal(longBook.positions[1].unpriced_reason, "unpriced entry 2026-12-11");
    assert.equal(longBook.positions[1].entry_close, 100);
    assert.equal(longBook.positions[1].exit_close, null);
    assert.equal(longBook.positions[2].superseded_by, "acc-new");
    assert.equal(all.json.counts.unpriced, 1);

    const onlyLong = await call(base, "/api/v1/ledger/books?side=long");
    assert.deepEqual(onlyLong.json.books.map((book) => book.side), ["long"]);
    const ignoredSide = await call(base, "/api/v1/ledger/books?side=sideways");
    assert.equal(ignoredSide.json.books.length, 2);

    const unpriced = await call(base, "/api/v1/ledger/books?state=unpriced");
    assert.deepEqual(unpriced.json.books[0].positions.map((row) => row.label), ["unpriced"]);
    const superseded = await call(base, "/api/v1/ledger/books?state=superseded");
    assert.deepEqual(superseded.json.books[0].positions.map((row) => row.ticker), ["CCC"]);
    const bogusState = await call(base, "/api/v1/ledger/books?state=whatever");
    assert.equal(bogusState.json.state, "all");
    assert.equal(bogusState.json.books.length, 2);
  } finally {
    await stop(server, db);
  }
});

test("cohorts return open and closed rows with horizons, outcomes, unpriced reasons and corrections", async () => {
  const db = liveDb();
  addClosedCohort(db, { ticker: "AAA", aix: 70, excess: 0.10 });
  addClosedCohort(db, { ticker: "BBB", aix: 80, excess: 0.02, horizon: 20 });
  addClosedCohort(db, { ticker: "CCC", aix: 60, unpriced: "unpriced exit 2026-12-18" });
  addClosedCohort(db, { ticker: "DDD", aix: 90, excess: 0.04, superseded: "2026-12-15T00:00:00.000Z" });
  db.prepare(`INSERT INTO cohorts(row_key, ticker, direction, kind, observed_at, entry_date,
    entry_close, horizon_days, exit_date, state, created_at, rules_version, accession)
    VALUES('rk-open','EEE','bullish','open_market_buy',?,?,100,5,?,'open',?,'ledger-1','acc-open')`)
    .run(DAY, DAY, "2026-12-18", STAMP);

  const { server, base } = await serve(db);
  try {
    const all = await call(base, "/api/v1/ledger/cohorts");
    assert.equal(all.status, 200);
    assert.equal(all.json.rules_version, "ledger-1");
    assert.deepEqual(all.json.cohorts.map((row) => [row.ticker, row.label]), [
      ["AAA", "closed"], ["CCC", "unpriced"], ["DDD", "superseded"],
      ["EEE", "open"], ["BBB", "closed"]
    ]);
    const closedRow = all.json.cohorts.find((row) => row.ticker === "AAA");
    assert.equal(closedRow.excess_return, 0.10);
    assert.equal(closedRow.entry_close, 100);
    assert.equal(closedRow.exit_close, 110);
    assert.equal(closedRow.aix, 70);
    const unpricedRow = all.json.cohorts.find((row) => row.ticker === "CCC");
    assert.equal(unpricedRow.unpriced_reason, "unpriced exit 2026-12-18");
    assert.equal(unpricedRow.excess_return, null);

    assert.deepEqual((await call(base, "/api/v1/ledger/cohorts?state=open")).json.cohorts.map((r) => r.ticker), ["EEE"]);
    assert.deepEqual((await call(base, "/api/v1/ledger/cohorts?state=closed")).json.cohorts.map((r) => r.ticker), ["AAA", "DDD", "BBB"]);
    assert.deepEqual((await call(base, "/api/v1/ledger/cohorts?state=unpriced")).json.cohorts.map((r) => r.ticker), ["CCC"]);
    assert.deepEqual((await call(base, "/api/v1/ledger/cohorts?horizon=20")).json.cohorts.map((r) => r.ticker), ["BBB"]);
    assert.equal((await call(base, "/api/v1/ledger/cohorts?horizon=7")).json.horizon, null);
    assert.equal((await call(base, "/api/v1/ledger/cohorts?limit=2")).json.cohorts.length, 2);
  } finally {
    await stop(server, db);
  }
});

test("demo mode has no ledger: the API says unavailable and the shell still serves /ledger", async () => {
  const db = openDb(":memory:");
  const { server, base } = await serve(db);
  try {
    const res = await call(base, "/api/v1/ledger");
    assert.equal(res.status, 200);
    assert.equal(res.json.source, "demo");
    assert.equal(res.json.demo, true);
    assert.equal(res.json.available, false);
    assert.equal(res.json.empty, true);
    assert.equal(res.json.rules_version, "ledger-1");
    assert.equal(res.json.success_read.status, "pending");
    assert.equal(res.json.kill_clock.days_remaining, 120);

    const books = await call(base, "/api/v1/ledger/books");
    assert.equal(books.json.available, false);
    assert.deepEqual(books.json.books, []);
    const cohorts = await call(base, "/api/v1/ledger/cohorts");
    assert.equal(cohorts.json.available, false);
    assert.deepEqual(cohorts.json.cohorts, []);

    // The route exists in demo even though the page has no ledger; the page gates on mode.
    const shell = await fetch(`${base}/ledger`, { headers: { Accept: "text/html" } });
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /<div id="app">/);
  } finally {
    await stop(server, db);
  }
});

/** `count` ledger days starting at `from`, so a 60- or 120-day clock really elapses. */
function manyLedgerDays(db, count) {
  for (let i = 0; i < count; i++) {
    const day = new Date(Date.parse("2026-10-01T12:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
    db.prepare("INSERT INTO ledger_days(d, created_at, rules_version) VALUES(?,?,'ledger-1')").run(day, STAMP);
  }
}

test("at 60 days a fully met ledger passes and thin labels clear at the sample floor", async () => {
  const db = liveDb();
  manyLedgerDays(db, 60);
  for (let i = 0; i < 150; i++) {
    addClosedCohort(db, {
      ticker: `T${String(i).padStart(3, "0")}`,
      aix: 50 + i,
      excess: 0.001 * (i + 1)
    });
  }
  const long = addBook(db, "long");
  for (let i = 0; i < 30; i++) addPosition(db, long, { ticker: `T${String(i).padStart(2, "0")}`, excess: 0.01 });

  const { server, base } = await serve(db);
  try {
    const res = await call(base, "/api/v1/ledger");
    assert.equal(res.status, 200);
    assert.equal(res.json.success_read.elapsed_days, 60);
    assert.equal(res.json.success_read.remaining_days, 0);
    assert.equal(res.json.success_read.ready, true);
    assert.equal(res.json.success_read.status, "pass");
    assert.equal(res.json.success_read.met_count, 5);
    for (const threshold of res.json.success_read.thresholds) {
      assert.equal(threshold.met, true, threshold.id);
      assert.equal(threshold.thin, false, threshold.id);
    }
    assert.equal(res.json.metrics.cohorts[5].ic, 1);
    assert.equal(res.json.metrics.cohorts[5].thin, false);
    assert.equal(res.json.metrics.cohorts[5].ic_thin, false);
    assert.equal(res.json.metrics.books.long.thin, false);
    assert.equal(res.json.metrics.books.long.drawdown_thin, false);
    assert.equal(res.json.kill_clock.elapsed_days, 60);
    assert.equal(res.json.kill_clock.days_remaining, 60);
    assert.equal(res.json.kill_clock.triggered, false);
  } finally {
    await stop(server, db);
  }
});

test("at 120 days a missed read trips the kill clock and never hides the thresholds", async () => {
  const db = liveDb();
  manyLedgerDays(db, 130);
  const { server, base } = await serve(db);
  try {
    const res = await call(base, "/api/v1/ledger");
    const read = res.json.success_read;
    assert.equal(read.ready, true);
    assert.equal(read.status, "miss");
    assert.equal(read.met_count, 0);
    assert.equal(res.json.kill_clock.reached, true);
    assert.equal(res.json.kill_clock.elapsed_days, 120);
    assert.equal(res.json.kill_clock.days_remaining, 0);
    assert.equal(res.json.kill_clock.triggered, true);
  } finally {
    await stop(server, db);
  }
});

test("ledger endpoints are documented in the OpenAPI schema", async () => {
  const db = liveDb();
  const { server, base } = await serve(db);
  try {
    const spec = await (await fetch(`${base}/openapi.json`)).json();
    assert.ok(spec.paths["/api/v1/ledger"]);
    assert.ok(spec.paths["/api/v1/ledger/books"]);
    assert.ok(spec.paths["/api/v1/ledger/cohorts"]);
  } finally {
    await stop(server, db);
  }
});

test("the SPA ships the ledger page, its mode gate, its health strip and its empty state", async () => {
  const db = liveDb();
  const { server, base } = await serve(db);
  try {
    const shell = await fetch(`${base}/ledger`, { headers: { Accept: "text/html" } });
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /<div id="app">/);

    const view = await (await fetch(`${base}/views/ledger.js`)).text();
    assert.match(view, /Forward paper ledger/);
    assert.match(view, /Success read/);
    assert.match(view, /Kill clock/);
    assert.match(view, /thin sample/);
    assert.match(view, /Equal weight/);
    assert.match(view, /Demo mode has no ledger/);
    assert.match(view, /Results arrive after the first horizon/);
    assert.match(view, /Ingest health/);
    assert.match(view, /last success/);
    assert.match(view, /throttled/);
    assert.match(view, /never run/);
    assert.match(view, /rejects/);
    assert.match(view, /unpriced days/);
    assert.match(view, /correction events/);
    assert.match(view, /rules_version/);

    const app = await (await fetch(`${base}/app.js`)).text();
    assert.match(app, /renderLedger/);
    // The ledger is the track record and keeps its retired hash as an alias.
    assert.match(app, /pattern: \["track-record"\], aliases: \[\["ledger"\]\]/);
    assert.match(app, /NAV\.map/);
    assert.match(app, /meta\.demo/);

    const api = await (await fetch(`${base}/api.js`)).text();
    assert.match(api, /ledger: \(\) =>/);
    assert.match(api, /ledgerBooks:/);
    assert.match(api, /ledgerCohorts:/);
    assert.match(api, /ingestStatus:/);

    const css = await (await fetch(`${base}/styles.css`)).text();
    assert.match(css, /\.ledger-strip/);
    assert.match(css, /\.threshold-row/);

    const docs = await (await fetch(`${base}/views/api-docs.js`)).text();
    assert.match(docs, /\/api\/v1\/ledger/);
    assert.match(docs, /success_read/);
  } finally {
    await stop(server, db);
  }
});


