// The OCC options source: one paced transport, a raw JSON cache keyed by symbol and report day, a
// parser that keeps volume and per-series open interest, and a typed failure for a missing or thin
// symbol. Ticket 04 stores the parsed aggregate; classification is ticket 05's job, so a stored
// document yields an observation and no signal.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { getOccObservation, rawClose, upsertPriceBar } from "../src/repo.js";
import { retryFiling } from "../src/retry.js";
import { getSource, listSources } from "../src/sources/index.js";
import {
  createOccTransport, fetch, occReportDay, occVolumeUrl, parse, price, store
} from "../src/sources/occ.js";

const DAY = "2026-12-11";
const OPEN = new Date("2026-12-14T22:00:00Z");
const AT = OPEN.toISOString();
const fixture = (name) => readFileSync(new URL(`./fixtures/occ/${name}`, import.meta.url), "utf8");
const fixtureReport = () => ({
  symbol: "IBM",
  report_date: DAY,
  fetched_at: "2026-12-14T22:00:00.000Z",
  volume: { call: fixture("ibm-volume-call.csv"), put: fixture("ibm-volume-put.csv") },
  series: fixture("ibm-series.txt")
});
const bytesOf = (report) => Buffer.from(JSON.stringify(report));

function candidate(symbol = "IBM") {
  return {
    source_id: "occ-options",
    external_id: `${symbol}-${DAY}`,
    subject: symbol,
    symbol,
    report_date: DAY,
    informed_at: DAY,
    publication_date: "2026-12-14",
    accepted_at: AT
  };
}

const fakeResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  async text() { return body; }
});

function liveDb(...tickers) {
  const db = openDb(":memory:", { mode: "live" });
  const insert = (ticker) => db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(NULL, ?, ?, 'Nasdaq', 'committed', ?, ?)`).run(ticker, `${ticker} Inc`, AT, AT);
  for (const ticker of tickers) insert(ticker);
  return db;
}

async function parseReport(report = fixtureReport(), symbol = report.symbol) {
  return parse(bytesOf(report), candidate(symbol));
}

test("occ-options is registered with the structural positioning descriptor", () => {
  const source = getSource("occ-options");
  assert.ok(source, "the source is registered");
  assert.ok(listSources().some((entry) => entry.descriptor.id === "occ-options"));
  const descriptor = source.descriptor;
  assert.equal(descriptor.lens, "positioning");
  assert.equal(descriptor.provenance_floor, 0.7);
  assert.equal(descriptor.lag_kind, "snapshot");
  assert.equal(descriptor.eligibility_rule, "corroborated_or_high");
  assert.equal(descriptor.strength_model, "ratio_tiers");
  assert.equal(descriptor.half_life, 8);
  assert.deepEqual(descriptor.ratio_tiers, [4, 6, 8, 12]);
  assert.deepEqual([...descriptor.kinds].sort(), [
    "options_skew_bearish", "options_skew_bullish", "unusual_call_volume", "unusual_put_volume"
  ]);
});

test("discovery targets the prior trading day for every active symbol", async () => {
  assert.equal(occReportDay(OPEN), DAY);
  const plan = await getSource("occ-options").discover({
    members: [{ cik: "1", ticker: "AAA", name: "A" }, { cik: "2", ticker: "BBB", name: "B" }],
    now: OPEN,
    mode: "nightly"
  });
  assert.equal(plan.polled, 2);
  const candidates = plan.subjects.flatMap((subject) => subject.groups.flatMap((group) => group.candidates));
  assert.deepEqual(candidates.map((row) => row.external_id).sort(), [`AAA-${DAY}`, `BBB-${DAY}`]);
  for (const row of candidates) {
    assert.equal(row.report_date, DAY);
    assert.equal(row.informed_at, DAY, "the informed instant is the prior close");
    assert.equal(row.publication_date, "2026-12-14");
    assert.equal(row.accepted_at, AT);
  }
});

test("the backfill is forward-only and plans no options subjects", async () => {
  const plan = await getSource("occ-options").discover({
    members: [{ cik: "1", ticker: "AAA", name: "A" }], now: OPEN, mode: "backfill"
  });
  assert.equal(plan.polled, 0);
  assert.deepEqual(plan.subjects, []);
});

test("the transport requests call volume, put volume and series, paces one second apart, and caches raw JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-occ-"));
  try {
    const requests = [];
    const sleeps = [];
    let clock = 1_000;
    const transport = createOccTransport({
      cacheDir: dir,
      fetchImpl: async (url) => {
        requests.push(url);
        if (url.includes("series-search")) return fakeResponse(fixture("ibm-series.txt"));
        if (url.includes("porc=P")) return fakeResponse(fixture("ibm-volume-put.csv"));
        return fakeResponse(fixture("ibm-volume-call.csv"));
      },
      nowMs: () => clock,
      sleep: async (ms) => { sleeps.push(ms); clock += ms; }
    });

    const first = await transport.getSymbolReport("IBM", DAY);
    assert.equal(first.ok, true);
    assert.equal(first.fromCache, false);
    assert.equal(requests.length, 3);
    assert.match(requests[0], new RegExp(occVolumeUrl("IBM", DAY, "C").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(requests[1], /porc=P/);
    assert.match(requests[2], /series-search\?symbolType=U&symbol=IBM/);
    assert.equal(sleeps[0], 0, "the first request is not delayed");
    assert.equal(sleeps[1], 1_000);
    assert.equal(sleeps[2], 1_000);

    const cached = join(dir, DAY, "IBM.json");
    assert.ok(existsSync(cached), "the raw response is cached by symbol and day");
    assert.equal(JSON.parse(readFileSync(cached, "utf8")).symbol, "IBM");

    const second = await transport.getSymbolReport("IBM", DAY);
    assert.equal(second.fromCache, true);
    assert.equal(requests.length, 3, "a rerun reuses the cache instead of a network call");
    assert.deepEqual(second.document.volume, first.document.volume);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a 404 becomes a typed not_found rejection rather than a thrown job", async () => {
  const transport = createOccTransport({
    cacheDir: null,
    fetchImpl: async () => fakeResponse("", 404),
    sleep: async () => {}
  });
  const document = await fetch(transport, candidate("MISSING"));
  assert.equal(document.bytes.length > 0, true);
  const result = await parse(document.bytes, candidate("MISSING"));
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "not_found");
});

test("a parsed report carries both volume sides, every series and the open-interest totals", async () => {
  const result = await parseReport();
  assert.equal(result.ok, true);
  const document = result.document;
  assert.equal(document.call_volume, 9_044);
  assert.equal(document.put_volume, 6_188);
  assert.deepEqual(document.call_volume_accounts, { C: 4_213, F: 28, M: 4_803 });
  assert.deepEqual(document.put_volume_accounts, { C: 3_213, F: 33, M: 2_942 });
  assert.equal(document.series_count, 4);
  assert.equal(document.call_open_interest, 26);
  assert.equal(document.put_open_interest, 74);
  assert.deepEqual(document.series[0], {
    expiry: "2026-12-18", strike: 100, call_oi: 10, put_oi: 25, position_limit: 25_000_000
  });
  assert.deepEqual(document.series[3], {
    expiry: "2027-06-17", strike: 120, call_oi: 5, put_oi: 0, position_limit: 25_000_000
  });
  assert.equal(document.spot, null, "spot is filled by the price hook, never invented by the parser");
});

test("a parsed report carries the publication day, falling back to its own fetch instant", async () => {
  const withCandidate = await parseReport();
  assert.equal(withCandidate.document.publication_date, "2026-12-14");
  const noCandidate = await parse(bytesOf(fixtureReport()), { ...candidate(), publication_date: undefined });
  assert.equal(noCandidate.ok, true);
  assert.equal(noCandidate.document.publication_date, "2026-12-14", "the fetched_at day is the publication");
  const empty = await parse(bytesOf({ ...fixtureReport(), fetched_at: null }), { ...candidate(), publication_date: undefined });
  assert.equal(empty.document.publication_date, "", "no candidate day and no fetch instant leaves it empty");
});

test("a malformed and a thin symbol are typed and keep the pass alive", async () => {
  const malformed = await parseReport({ ...fixtureReport(), volume: { call: "nope", put: "nope" } });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.rejection.code, "malformed_body");

  const thin = await parseReport({
    ...fixtureReport(),
    symbol: "QQQ",
    volume: { call: fixture("ibm-thin-volume-call.csv"), put: fixture("ibm-thin-volume-put.csv") },
    series: fixture("ibm-thin-series.txt")
  }, "QQQ");
  assert.equal(thin.ok, false);
  assert.equal(thin.rejection.code, "thin_symbol");
});

test("spot comes from the cached bar and a missing bar degrades to volume-only", async () => {
  const db = liveDb("IBM");
  try {
    upsertPriceBar(db, {
      ticker: "IBM", d: DAY, open: 189, high: 191, low: 188, close: 190.5,
      adjclose: 190.5, volume: 1_000, events: [], source: "yahoo", retrieved_at: AT
    });
    const parsed = await parseReport();
    const prepared = await price(db, { candidate: candidate(), parsed, prices: null, at: AT });
    assert.deepEqual(prepared, { errors: [], unpriced: [] });
    assert.equal(parsed.document.spot, 190.5);
    assert.equal(parsed.document.spot_source, "cache");

    db.prepare("DELETE FROM price_bars").run();
    const missing = await parseReport();
    const empty = await price(db, { candidate: candidate(), parsed: missing, prices: null, at: AT });
    assert.deepEqual(empty, { errors: [], unpriced: [] });
    assert.equal(missing.document.spot, null);
    assert.equal(missing.document.spot_source, "none");
  } finally {
    db.close();
  }
});

test("the price hook fills a missing spot from the price transport", async () => {
  const db = liveDb("IBM");
  try {
    const calls = [];
    const prices = {
      async getDailyBars(ticker) {
        calls.push(ticker);
        return {
          ok: true,
          bars: [{ d: DAY, open: 100, high: 110, low: 99, close: 105, adjclose: 105, volume: 10 }],
          events: []
        };
      }
    };
    const parsed = await parseReport();
    await price(db, { candidate: candidate(), parsed, prices, at: AT });
    assert.equal(calls.length, 1);
    assert.equal(parsed.document.spot, 105);
    assert.equal(parsed.document.spot_source, "close");
    assert.equal(rawClose(db, "IBM", DAY), 105);
  } finally {
    db.close();
  }
});

test("the store upserts one observation, writes no signal, and is idempotent", async () => {
  const db = liveDb("IBM");
  try {
    const parsed = await parseReport();
    const record = {
      candidate: candidate(), parsed, source: getSource("occ-options").descriptor,
      fetchedAt: AT, rawPath: "data/raw/occ-options-IBM-2026-12-11.json",
      rawSha256: "abc", sourceUrl: "https://marketdata.theocc.com/volume-query", calibration: 0
    };
    const first = store(db, record);
    assert.deepEqual(first, { state: "parsed", rejection: null, row_keys: [], alert_days: [] });

    const observation = getOccObservation(db, "IBM", DAY);
    assert.equal(observation.call_volume, 9_044);
    assert.equal(observation.put_volume, 6_188);
    assert.equal(observation.series_count, 4);
    assert.equal(observation.publication_date, "2026-12-14");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "parsed");

    record.parsed.document.call_volume = 1;
    store(db, record);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM occ_observations").get().n, 1);
    assert.equal(getOccObservation(db, "IBM", DAY).call_volume, 1);
  } finally {
    db.close();
  }
});

test("a rejected symbol keeps its inbox reason and stores no observation", async () => {
  const db = liveDb("IBM");
  try {
    const parsed = await parseReport({ ...fixtureReport(), volume: { call: "nope", put: "nope" } });
    const result = store(db, {
      candidate: candidate(), parsed, source: getSource("occ-options").descriptor,
      fetchedAt: AT, rawPath: null, rawSha256: null, sourceUrl: null, calibration: 0
    });
    assert.equal(result.state, "rejected");
    assert.equal(result.rejection.code, "malformed_body");
    assert.match(db.prepare("SELECT reject_reason FROM filings_inbox").get().reject_reason, /malformed_body/);
    assert.equal(getOccObservation(db, "IBM", DAY), null);
  } finally {
    db.close();
  }
});

test("one failed symbol does not stop the nightly pass", async () => {
  const db = liveDb("IBM", "MSFT", "BAD");
  try {
    const reports = {
      IBM: fixtureReport(),
      MSFT: { ...fixtureReport(), symbol: "MSFT", volume: { call: "nope", put: "nope" } }
    };
    const transport = {
      async getSymbolReport(symbol, day) {
        assert.equal(day, DAY);
        if (symbol === "BAD") return { ok: false, status: 404 };
        return {
          ok: true,
          fromCache: false,
          document: { ...reports[symbol], urls: {} }
        };
      }
    };
    const report = await runDaily(db, {
      transport, sources: [getSource("occ-options")], now: OPEN, rawDir: null
    });
    assert.equal(report.status, "ok");
    assert.equal(report.rejects, 2);
    assert.equal(report.signals_stored, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM occ_observations").get().n, 1);
    assert.equal(getOccObservation(db, "IBM", DAY).symbol, "IBM");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox WHERE state = 'rejected'").get().n, 2);
  } finally {
    db.close();
  }
});

test("a rejected symbol retries through its own accession and stores the observation", async () => {
  const db = liveDb("IBM");
  try {
    const source = getSource("occ-options");
    const parsed = await parseReport({ ...fixtureReport(), volume: { call: "nope", put: "nope" } });
    store(db, {
      candidate: candidate(), parsed, source: source.descriptor,
      fetchedAt: AT, rawPath: null, rawSha256: null, sourceUrl: null, calibration: 0
    });
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "rejected");

    const transport = {
      async getSymbolReport(symbol, day) {
        assert.equal(symbol, "IBM");
        assert.equal(day, DAY);
        return { ok: true, fromCache: false, document: { ...fixtureReport(), urls: {} } };
      }
    };
    const result = await retryFiling(db, `IBM-${DAY}`, { transports: { "occ-options": transport }, at: AT, rawDir: null });
    assert.equal(result.outcome, "parsed", result.rejection?.message);
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "parsed");
    assert.equal(getOccObservation(db, "IBM", DAY).call_volume, 9_044);
  } finally {
    db.close();
  }
});
