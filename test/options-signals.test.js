// Options classification: unusual call/put volume against the 20-session median, and a skew proxy
// from near-the-money open interest. The classifier is pure; the store seam proves the row shape,
// the report-date observation, the skew-unavailable reason and rerun idempotency.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { getOccObservation, getSignal, upsertOccObservation } from "../src/repo.js";
import { getSource } from "../src/sources/index.js";
import { store } from "../src/sources/occ.js";
import {
  BASELINE_SESSIONS, MIN_CONTRACTS, MIN_VOLUME_MULTIPLE, classifyOptions, skewFromSeries
} from "../src/options-signals.js";

const DAY = "2026-12-11";
const AT = "2026-12-14T22:00:00.000Z";
const symbol = "IBM";

function prior(count = BASELINE_SESSIONS, over = {}) {
  const rows = [];
  for (let index = 0; index < count; index++) {
    const day = new Date(Date.parse("2026-12-10T00:00:00Z") - index * 86_400_000).toISOString().slice(0, 10);
    rows.push({
      report_date: day,
      call_volume: 1_000,
      put_volume: 800,
      call_open_interest: 100,
      put_open_interest: 100,
      ...over
    });
  }
  return rows;
}

const report = (over = {}) => ({
  symbol,
  report_date: DAY,
  publication_date: "2026-12-14",
  call_volume: 5_000,
  put_volume: 400,
  call_open_interest: 120,
  put_open_interest: 110,
  series: [],
  spot: null,
  ...over
});

// Strikes cluster around a $100 spot; every expiry is at least a week out.
const series = () => [
  { expiry: "2026-12-18", strike: 95, call_oi: 20, put_oi: 10, position_limit: 1 },
  { expiry: "2026-12-18", strike: 100, call_oi: 40, put_oi: 20, position_limit: 1 },
  { expiry: "2026-12-18", strike: 105, call_oi: 10, put_oi: 5, position_limit: 1 },
  { expiry: "2027-01-15", strike: 100, call_oi: 50, put_oi: 25, position_limit: 1 }
];

test("cold start emits nothing until twenty prior sessions exist", () => {
  const nineteen = classifyOptions({ report: report(), prior: prior(19) });
  assert.deepEqual(nineteen.signals, []);
  assert.match(nineteen.note, /cold start/i);

  const twenty = classifyOptions({ report: report(), prior: prior(20) });
  assert.equal(twenty.signals.length, 1);
  assert.equal(twenty.signals[0].kind, "unusual_call_volume");
});

test("call volume must reach four times the median, rise in open interest and clear 500 contracts", () => {
  const atFloor = classifyOptions({ report: report({ call_volume: 4_000 }), prior: prior() });
  assert.equal(atFloor.signals[0]?.ratio, MIN_VOLUME_MULTIPLE);

  const belowMedian = classifyOptions({ report: report({ call_volume: 3_999 }), prior: prior() });
  assert.deepEqual(belowMedian.signals, []);

  const fallingOi = classifyOptions({
    report: report({ call_open_interest: 100 }), prior: prior()
  });
  assert.deepEqual(fallingOi.signals, []);

  const belowFloor = classifyOptions({ report: report({ call_volume: 499 }), prior: prior() });
  assert.deepEqual(belowFloor.signals, []);
  assert.equal(MIN_CONTRACTS, 500);
});

test("put and call volume map to their own kinds and directions", () => {
  const puts = classifyOptions({
    report: report({ call_volume: 400, put_volume: 6_400, put_open_interest: 120 }),
    prior: prior()
  });
  assert.equal(puts.signals.length, 1);
  assert.equal(puts.signals[0].kind, "unusual_put_volume");
  assert.equal(puts.signals[0].direction, "bearish");
  assert.equal(puts.signals[0].ratio, 8);

  const calls = classifyOptions({ report: report(), prior: prior() });
  assert.equal(calls.signals[0].kind, "unusual_call_volume");
  assert.equal(calls.signals[0].direction, "bullish");
});

test("a near-the-money call-heavy book reads bullish and a put-heavy book bearish", () => {
  const bullish = skewFromSeries(series(), 100, DAY);
  assert.equal(bullish.available, true);
  assert.equal(bullish.direction, "bullish");
  assert.equal(bullish.ratio, 2);

  const putHeavy = series().map((row) => ({ ...row, call_oi: row.put_oi, put_oi: row.call_oi }));
  const bearish = skewFromSeries(putHeavy, 100, DAY);
  assert.equal(bearish.direction, "bearish");
  assert.equal(bearish.ratio, 2);
});

test("skew needs spot and both sides inside the moneyness band", () => {
  assert.match(skewFromSeries(series(), null, DAY).reason, /skew unavailable/i);

  const outOfBand = series().map((row) => ({ ...row, strike: row.strike * 2 }));
  assert.match(skewFromSeries(outOfBand, 100, DAY).reason, /skew unavailable/i);

  const oneSide = series().map((row) => ({ ...row, put_oi: 0 }));
  assert.match(skewFromSeries(oneSide, 100, DAY).reason, /skew unavailable/i);

  const expired = series().map((row) => ({ ...row, expiry: "2026-12-12" }));
  assert.equal(skewFromSeries(expired, 100, DAY).available, false, "a series inside two days of expiry is calendar noise");
});

test("thin coverage emits volume only and records why skew is unavailable", () => {
  const result = classifyOptions({
    report: report({ series: series().map((row) => ({ ...row, put_oi: 0 })) }), prior: prior()
  });
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].kind, "unusual_call_volume");
  assert.match(result.note, /skew unavailable/i);
  assert.match(result.signals[0].skew_note, /skew unavailable/i);
});

test("a sufficient skew adds its own signal beside the volume signal", () => {
  const result = classifyOptions({ report: report({ series: series(), spot: 100 }), prior: prior() });
  assert.deepEqual(result.signals.map((row) => row.side).sort(), ["C", "SKEW"]);
  const skew = result.signals.find((row) => row.side === "SKEW");
  assert.equal(skew.kind, "options_skew_bullish");
  assert.equal(skew.ratio, 2);
});

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(NULL, ?, 'IBM Inc', 'NYSE', 'committed', ?, ?)`).run(symbol, AT, AT);
  return db;
}

function seedHistory(db, rows = prior()) {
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
      spot: null,
      spot_source: "none",
      created_at: AT
    });
  }
}

function record(over = {}) {
  const document = report({
    series: series(),
    spot: 100,
    ...over
  });
  return {
    candidate: {
      source_id: "occ-options",
      external_id: `${symbol}-${DAY}`,
      subject: symbol,
      symbol,
      report_date: DAY,
      informed_at: DAY,
      publication_date: "2026-12-14",
      accepted_at: AT
    },
    parsed: { ok: true, document },
    source: getSource("occ-options").descriptor,
    fetchedAt: AT,
    rawPath: `data/raw/occ-options-${symbol}-${DAY}.json`,
    rawSha256: "abc",
    sourceUrl: "https://marketdata.theocc.com/volume-query",
    calibration: 0
  };
}

test("the store persists the ratio, both dates, source fields and one key per accession and side", () => {
  const db = liveDb();
  try {
    seedHistory(db);
    const result = store(db, record());
    assert.equal(result.state, "parsed");
    assert.deepEqual(result.row_keys.sort(), [`${symbol}-${DAY}|C`, `${symbol}-${DAY}|SKEW`]);

    const signal = getSignal(db, db.prepare("SELECT id FROM signals WHERE kind = 'unusual_call_volume'").get().id);
    assert.equal(signal.external_id, `${symbol}-${DAY}|C`);
    assert.equal(signal.observed_at, AT, "the observed instant is the publication, not the report session");
    assert.equal(signal.informed_at, `${DAY}T00:00:00.000Z`, "the informed instant stays the report session");
    assert.equal(signal.publication_date, "2026-12-14");
    assert.equal(signal.settlement_date, DAY);
    assert.equal(signal.ratio, 5);
    assert.equal(signal.ratio_tiers, "[4,6,8,12]");
    assert.equal(signal.source_id, "occ-options");
    assert.equal(signal.eligibility_rule, "corroborated_or_high");
    assert.equal(signal.strength_model, "ratio_tiers");
    assert.equal(signal.lens, "positioning");
    assert.equal(signal.price_usd, 100);
    assert.equal(signal.price_fallback, true);
    assert.ok(signal.detail.includes("Skew available") || signal.detail.includes("skew"));

    const skew = getSignal(db, db.prepare("SELECT id FROM signals WHERE kind = 'options_skew_bullish'").get().id);
    assert.equal(skew.external_id, `${symbol}-${DAY}|SKEW`);
    assert.equal(skew.ratio, 2);
  } finally {
    db.close();
  }
});

test("the store refuses a report with no publication date", () => {
  const db = liveDb();
  try {
    seedHistory(db);
    const broken = record({ publication_date: "" });
    broken.candidate.publication_date = "";
    assert.throws(() => store(db, broken), /publication date/i);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  } finally {
    db.close();
  }
});

test("a rerun of the same accession keeps one row per side", () => {
  const db = liveDb();
  try {
    seedHistory(db);
    store(db, record());
    store(db, record());
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 2);
    assert.equal(getOccObservation(db, symbol, DAY).call_volume, 5_000);
  } finally {
    db.close();
  }
});

test("a cold-start document stores its observation and no signal, with the reason on the inbox", () => {
  const db = liveDb();
  try {
    seedHistory(db, prior(10));
    const result = store(db, record());
    assert.deepEqual(result.row_keys, []);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.equal(getOccObservation(db, symbol, DAY).call_volume, 5_000);
    const inbox = db.prepare("SELECT note FROM filings_inbox").get();
    assert.match(inbox.note, /cold start/i);
  } finally {
    db.close();
  }
});
