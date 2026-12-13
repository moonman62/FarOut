// Ticket 06: positioning is index-eligible alone but a book slot needs a same-direction second lens
// or an AIX at the high bar. Alerts follow the book gate and stay watchlist-only at strength 4-5;
// cohorts follow index eligibility instead, so a lone priced print is still measurable. The alert
// key is (ticker, day), so two bullish sides of one report are one alert and a rerun is idempotent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { getSignal, ingestSignal, upsertIssuerStub, upsertOccObservation } from "../src/repo.js";
import { getSource } from "../src/sources/index.js";
import { store } from "../src/sources/occ.js";
import { alertEligible, ledgerEligible, scoreIssuer } from "../src/scoring.js";
import { LIVE_METHODOLOGY_VERSION, POSITIONING_BOOK_AIX } from "../src/config.js";
import { recordStoreAlerts, replayAlertsForSignals } from "../src/alerts.js";
import { runLedgerDay } from "../src/ledger-run.js";
import { priceSignalsFromCache } from "../src/prices.js";

const DAY = "2026-11-20";
const AT = "2026-12-10T22:00:00.000Z";
const NOW = new Date(AT);
const symbol = "IBM";
const history20 = JSON.parse(readFileSync(new URL("./fixtures/occ/history-20-null-spot.json", import.meta.url), "utf8"));
const history10 = JSON.parse(readFileSync(new URL("./fixtures/occ/history-10-cold-start.json", import.meta.url), "utf8"));

function liveDb({ watch = [symbol] } = {}) {
  const db = openDb(":memory:", { mode: "live" });
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(NULL, ?, 'IBM Inc', 'NYSE', 'committed', ?, ?)`).run(symbol, AT, AT);
  for (const ticker of watch) {
    db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?)").run(ticker, null, AT);
  }
  return db;
}

function seedHistory(db, rows) {
  for (const row of rows) {
    upsertOccObservation(db, {
      symbol,
      report_date: row.report_date,
      publication_date: row.report_date,
      fetched_at: AT,
      call_volume: row.call_volume,
      put_volume: row.put_volume,
      call_open_interest: row.call_open_interest,
      put_open_interest: row.put_open_interest,
      series: [],
      series_count: 0,
      spot: row.spot,
      spot_source: row.spot == null ? "none" : "cache",
      created_at: AT
    });
  }
}

const series = (extra = []) => [
  { expiry: "2026-12-18", strike: 95, call_oi: 80, put_oi: 10, position_limit: 1 },
  { expiry: "2026-12-18", strike: 105, call_oi: 80, put_oi: 10, position_limit: 1 },
  ...extra
];

function report(over = {}) {
  return {
    symbol,
    report_date: DAY,
    publication_date: "2026-11-20",
    call_volume: 12_000,
    put_volume: 400,
    call_open_interest: 120,
    put_open_interest: 110,
    series: [],
    spot: 100,
    ...over
  };
}

function record(over = {}) {
  const document = report(over);
  return {
    candidate: {
      source_id: "occ-options",
      external_id: `${symbol}-${document.report_date}`,
      subject: symbol,
      symbol,
      report_date: document.report_date,
      informed_at: document.report_date,
      publication_date: document.publication_date,
      accepted_at: AT
    },
    parsed: { ok: true, document },
    source: getSource("occ-options").descriptor,
    fetchedAt: AT,
    rawPath: `data/raw/occ-options-${symbol}-${document.report_date}.json`,
    rawSha256: "abc",
    sourceUrl: "https://marketdata.theocc.com/volume-query",
    calibration: 0
  };
}

/** A priced same-direction first-lens peer on the prior day: corroboration without being on the day. */
function secondLens(db, { direction = "bullish", observed = "2026-11-19", lens = "insiders" } = {}) {
  upsertIssuerStub(db, { ticker: symbol, name: "IBM Inc", cik: "" });
  ingestSignal(db, {
    external_id: `peer-${direction}-${observed}`,
    row_key: `peer-${direction}-${observed}`,
    ticker: symbol,
    actor_id: null,
    lens,
    kind: direction === "bullish" ? "open_market_buy" : "open_market_sell",
    direction,
    title: `Second-lens ${direction} print`,
    detail: "A priced peer from another lens.",
    strength: 3,
    informed_at: observed,
    observed_at: `${observed}T12:00:00.000Z`,
    source_kind: lens === "insiders" ? "sec_form4" : "occ_options",
    source_ref: `peer-${observed}`,
    source_url: "https://example.test/peer",
    source: "live",
    provenance_quality: 0.9,
    crowding: 0.1,
    price_at_disclosure: 100,
    price_usd: 100,
    price_fallback: 1,
    eligibility_rule: "always",
    excerpt: "{}"
  });
}

const alerts = (db) => db.prepare("SELECT * FROM alerts ORDER BY id").all();
const signalKinds = (db) => db.prepare("SELECT kind FROM signals WHERE lens = 'positioning' ORDER BY id")
  .all().map((row) => row.kind);
const historyFor = (day) => history20.map((row, index) => ({
  ...row,
  report_date: new Date(Date.parse(`${day}T00:00:00Z`) - (index + 1) * 86_400_000).toISOString().slice(0, 10)
}));

/* ------------------------------------------------------------ alert gate unit */

const structural = (over = {}) => ({
  id: 1,
  ticker: symbol,
  lens: "positioning",
  kind: "unusual_call_volume",
  direction: "bullish",
  observed_at: `${DAY}T00:00:00.000Z`,
  price_usd: 100,
  source: "live",
  strength_model: "ratio_tiers",
  eligibility_rule: "corroborated_or_high",
  ...over
});

const peer = (over = {}) => ({
  id: 2,
  ticker: symbol,
  lens: "insiders",
  kind: "open_market_buy",
  direction: "bullish",
  observed_at: `${DAY}T12:00:00.000Z`,
  price_usd: 100,
  source: "live",
  ...over
});

test("alertEligible keeps the Form 4 and congressional rules", () => {
  assert.equal(alertEligible({ strength_model: "value_role", lens: "insiders", strength: 4 }), true);
  assert.equal(alertEligible({
    strength_model: "band_midpoint", lens: "insiders", price_usd: 100,
    actor: { status: "resolved", committees: [] }, sector: "Software"
  }), false, "a band row without committee fit does not alert");
  assert.equal(alertEligible({
    strength_model: "band_midpoint", lens: "insiders", price_usd: 100,
    actor: { status: "resolved", committees: ["FS00"] }, sector: "Financials"
  }), true, "a fitting band row still alerts");
});

test("a positioning alert requires the book gate, not just a threshold print", () => {
  assert.equal(alertEligible(structural(), { peers: [], aix: 40 }), false);
  assert.equal(alertEligible(structural(), { peers: [peer()], aix: 40 }), true, "a second lens opens it");
  assert.equal(alertEligible(structural(), { peers: [], aix: POSITIONING_BOOK_AIX }), true, "AIX at the bar opens it");
  assert.equal(alertEligible(structural(), { peers: [], aix: POSITIONING_BOOK_AIX - 1 }), false);
  assert.equal(alertEligible(structural(), { peers: [peer()], aix: 40 }), true);
  assert.equal(
    alertEligible(structural(), { peers: [peer({ lens: "positioning", kind: "options_skew_bullish" })], aix: 40 }),
    false,
    "a same-lens peer is a repeat, not a second lens"
  );
});

test("a positioning row without a stored rule still passes through the book gate", () => {
  const noRule = structural({ eligibility_rule: null });
  assert.equal(alertEligible(noRule, { peers: [], aix: 40 }), false, "the lens gates, not the rule column");
  assert.equal(alertEligible(noRule, { peers: [peer()], aix: 40 }), true, "a second lens opens it");
  assert.equal(alertEligible(noRule, { peers: [], aix: POSITIONING_BOOK_AIX }), true, "the AIX escape opens it");
});

test("a positioning alert needs a threshold-kind row and a resolved price", () => {
  assert.equal(alertEligible(structural({ strength_model: "value_role" }), { peers: [peer()], aix: 40 }), false);
  assert.equal(alertEligible(structural({ source: "demo" }), { peers: [peer()], aix: 40 }), true);
  assert.equal(alertEligible(structural({ price_usd: null }), { peers: [peer()], aix: 40 }), false);
});

/* ------------------------------------------------------- alert path integration */

test("a lone old strength-5 print is indexed but does not alert until a second lens lands", () => {
  const db = liveDb();
  try {
    seedHistory(db, history20);
    const stored = store(db, record());
    assert.equal(stored.state, "parsed");
    assert.deepEqual(stored.alert_days, [{ ticker: symbol, day: DAY }]);

    // No alert day is even offered by the store path, and a replay cannot force one.
    recordStoreAlerts(db, { alertDays: stored.alert_days, at: AT });
    assert.deepEqual(alerts(db), [], "a lone positioning print is out of alerting");

    const [row] = db.prepare("SELECT * FROM signals").all();
    const scored = scoreIssuer({ ticker: symbol, name: "IBM Inc", sector: null }, [row], NOW, 100, new Map(),
      { version: LIVE_METHODOLOGY_VERSION });
    assert.ok(scored.aix < POSITIONING_BOOK_AIX, `aIX ${scored.aix} is below the gate`);
    assert.equal(scored.components.book_eligible, false);

    secondLens(db);
    replayAlertsForSignals(db, db.prepare(
      "SELECT id, ticker, observed_at, publication_date FROM signals WHERE lens = 'positioning'"
    ).all(), { at: AT });

    const rows = alerts(db);
    assert.equal(rows.length, 1, "the second lens alerts the held print");
    assert.equal(rows[0].level, "critical");
    assert.equal(rows[0].count, 1);
  } finally {
    db.close();
  }
});

test("the alert key is ticker/day: both bullish sides are one alert, and a rerun is idempotent", () => {
  const db = liveDb();
  const fresh = "2026-12-09";
  try {
    seedHistory(db, historyFor(fresh));
    const stored = store(db, record({ report_date: fresh, publication_date: fresh, series: series() }));
    assert.deepEqual(stored.alert_days, [{ ticker: symbol, day: fresh }], "one day, whatever the side count");
    assert.deepEqual(signalKinds(db), ["unusual_call_volume", "options_skew_bullish"]);

    recordStoreAlerts(db, { alertDays: stored.alert_days, at: AT });
    let rows = alerts(db);
    assert.equal(rows.length, 1, "call volume and skew share the day's alert");
    assert.equal(rows[0].count, 2, "the body counts both bullish sides");

    store(db, record({ report_date: fresh, publication_date: fresh, series: series() }));
    recordStoreAlerts(db, { alertDays: stored.alert_days, at: AT });
    rows = alerts(db);
    assert.equal(rows.length, 1, "a rerun adds no second alert");
    assert.equal(rows[0].count, 2, "and does not double count");
  } finally {
    db.close();
  }
});

test("watchlist and strength 4-5 are both required on the positioning path", async () => {
  const unwatched = liveDb({ watch: [] });
  try {
    seedHistory(unwatched, history20);
    const stored = store(unwatched, record());
    recordStoreAlerts(unwatched, { alertDays: stored.alert_days, at: AT });
    assert.deepEqual(alerts(unwatched), []);
  } finally {
    unwatched.close();
  }

  const low = liveDb();
  try {
    seedHistory(low, history20);
    const stored = store(low, record({ call_volume: 6_000 }), {});
    const [row] = low.prepare("SELECT * FROM signals").all();
    assert.equal(row.strength, 3, "6x the median is strength 3");
    recordStoreAlerts(low, { alertDays: stored.alert_days, at: AT });
    assert.deepEqual(alerts(low), [], "strength 3 is below the alert floor even when corroborated");
  } finally {
    low.close();
  }
});

test("a fresh lone print reaches the high-AIX escape and alerts without a second lens", () => {
  const db = liveDb();
  const fresh = "2026-12-09";
  try {
    seedHistory(db, historyFor(fresh));
    const stored = store(db, record({ report_date: fresh, publication_date: fresh }));
    recordStoreAlerts(db, { alertDays: stored.alert_days, at: AT });
    const [alert] = alerts(db);
    assert.ok(alert, "the high-AIX escape alerts a lone fresh print");
    assert.equal(alert.day, fresh);
  } finally {
    db.close();
  }
});

test("a cold start stores no signal and no alert", () => {
  const db = liveDb();
  try {
    seedHistory(db, history10);
    const stored = store(db, record());
    assert.deepEqual(stored.row_keys, []);
    assert.deepEqual(stored.alert_days, []);
    recordStoreAlerts(db, { alertDays: stored.alert_days, at: AT });
    assert.deepEqual(alerts(db), []);
    assert.match(db.prepare("SELECT note FROM filings_inbox").get().note, /cold start/i);
  } finally {
    db.close();
  }
});

test("a null-spot report is volume-only, held from alerting until a close prices it", () => {
  const db = liveDb();
  try {
    seedHistory(db, history20);
    secondLens(db);
    const stored = store(db, record({ spot: null, series: series() }));
    assert.deepEqual(signalKinds(db), ["unusual_call_volume"], "no spot means no skew row");
    const [signal] = db.prepare("SELECT * FROM signals WHERE lens = 'positioning'").all();
    assert.equal(signal.price_usd, null);
    assert.match(signal.excerpt, /"skew":"unavailable"/);
    recordStoreAlerts(db, { alertDays: stored.alert_days, at: AT });
    assert.deepEqual(alerts(db), [], "an unpriced print waits");

    db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES(?,?,100,?)").run(signal.ticker, DAY, AT);
    const repriced = priceSignalsFromCache(db, { at: AT });
    replayAlertsForSignals(db, repriced, { at: AT });
    assert.equal(alerts(db).length, 1, "the close reprices it and the replay alerts it once");
  } finally {
    db.close();
  }
});

test("a structural row re-prices from its publication day, never its session", () => {
  const db = liveDb();
  const publication = "2026-11-23";
  try {
    seedHistory(db, history20);
    store(db, record({ report_date: DAY, publication_date: publication, spot: null, series: [] }));
    const [signal] = db.prepare("SELECT * FROM signals WHERE lens = 'positioning'").all();
    assert.equal(signal.price_usd, null);

    db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES(?,?,?,?)").run(signal.ticker, DAY, 91, AT);
    assert.deepEqual(priceSignalsFromCache(db), [], "a bar on the report session does not price it");
    assert.equal(db.prepare("SELECT price_usd FROM signals WHERE id = ?").get(signal.id).price_usd, null);

    db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES(?,?,?,?)")
      .run(signal.ticker, publication, 99, AT);
    assert.equal(priceSignalsFromCache(db).length, 1, "the publication-day close prices it");
    assert.equal(db.prepare("SELECT price_usd FROM signals WHERE id = ?").get(signal.id).price_usd, 99);
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------------- cohort gate */

test("cohort eligibility follows index eligibility, not the book gate", () => {
  const lone = {
    source: "live", lens: "positioning", kind: "unusual_call_volume", eligibility_rule: "corroborated_or_high",
    price_usd: 100, price_at_disclosure: 100, actor: null
  };
  assert.equal(ledgerEligible(lone), true, "a priced lone print opens cohorts despite no book slot");
  assert.equal(ledgerEligible({ ...lone, price_usd: null, price_at_disclosure: 0 }), false);
});

test("a lone priced positioning print opens two cohorts and no book position, once", async () => {
  const db = liveDb();
  try {
    upsertIssuerStub(db, { ticker: symbol, name: "IBM Inc", cik: "" });
    seedHistory(db, history20);
    store(db, record());

    await runLedgerDay(db, { day: DAY, now: NOW });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 2, "both horizons open");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_positions").get().n, 0, "no book slot at low AIX");

    await runLedgerDay(db, { day: DAY, now: NOW });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 2, "a rerun adds no cohort");
  } finally {
    db.close();
  }
});

test("an unpriced positioning print opens no cohort", async () => {
  const db = liveDb();
  try {
    upsertIssuerStub(db, { ticker: symbol, name: "IBM Inc", cik: "" });
    seedHistory(db, history20);
    store(db, record({ spot: null }));

    const [signal] = db.prepare("SELECT * FROM signals WHERE lens = 'positioning'").all();
    assert.equal(signal.price_usd, null);
    assert.equal(getSignal(db, signal.id).source, "live");
    await runLedgerDay(db, { day: DAY, now: NOW });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 0);
  } finally {
    db.close();
  }
});
