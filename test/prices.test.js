import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import {
  createYahooTransport,
  fetchDailyPrice,
  marketValue,
  priceUniverse,
  returnBetween,
  splitAdjustedShares
} from "../src/prices.js";
import { delistUniverseNotIn, getUnpricedDay, priceHealth, rawClose, upsertPriceBar } from "../src/repo.js";
import { storeFiling } from "../src/filings.js";
import { createApp } from "../src/server.js";
import { currentKey, loadOrCreateKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

const DAY = "2026-12-10";
const NOW = new Date("2026-12-10T22:30:00.000Z");

const epoch = (d) => Date.parse(`${d}T14:30:00Z`) / 1000;

/** Minimal Yahoo chart payload with parallel arrays, like the real endpoint. */
function chart(ticker, rows, { splits = {}, dividends = {} } = {}) {
  return {
    chart: {
      result: [{
        meta: { symbol: ticker, currency: "USD", exchangeName: "NMS" },
        timestamp: rows.map((r) => epoch(r.d)),
        events: { splits, dividends },
        indicators: {
          quote: [{
            open: rows.map((r) => r.open ?? r.close),
            high: rows.map((r) => r.high ?? r.close),
            low: rows.map((r) => r.low ?? r.close),
            close: rows.map((r) => r.close),
            volume: rows.map((r) => r.volume ?? 1000)
          }],
          adjclose: [{ adjclose: rows.map((r) => r.adjclose ?? r.close) }]
        }
      }],
      error: null
    }
  };
}

function fakeTransport(handler) {
  return {
    calls: [],
    async getDailyBars(ticker) {
      this.calls.push(ticker);
      return handler(ticker, this.calls.length);
    }
  };
}

function fakeResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

function addUniverse(db, cik, ticker) {
  const at = NOW.toISOString();
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(?,?,?,?, 'committed', ?, ?)`).run(cik, ticker, `${ticker} Corp`, "Nasdaq", at, at);
}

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
  return { status: res.status, json };
}

test("the transport identifies as a browser, asks for one chart file and paces requests", async () => {
  const requests = [];
  const sleeps = [];
  let clock = 1_000;
  const transport = createYahooTransport({
    fetchImpl: async (url, options) => {
      requests.push({ url, headers: options.headers });
      return fakeResponse(chart("AAPL", [{ d: DAY, close: 190 }]));
    },
    paceMs: 1_000,
    nowMs: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; }
  });

  const first = await transport.getDailyBars("AAPL");
  const second = await transport.getDailyBars("AAPL");

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(requests.length, 2, "one request per ticker fetch, never one per bar");
  assert.match(requests[0].url, /query1\.finance\.yahoo\.com\/v8\/finance\/chart\/AAPL/);
  assert.match(requests[0].url, /range=1y/);
  assert.match(requests[0].url, /interval=1d/);
  assert.match(requests[0].url, /events=div,split/);
  assert.match(requests[0].headers["User-Agent"], /Mozilla\/5\.0/);
  assert.equal(sleeps[0], 0, "the first request is not delayed");
  assert.ok(sleeps[1] >= 1_000, "the next request waits out the pace");
});

test("a bar file persists raw OHLC, adjusted close, events and its retrieval time", async () => {
  const db = liveDb();
  try {
    const transport = fakeTransport(() => ({
      ok: true,
      bars: [
        { d: "2026-12-09", open: 9.5, high: 10.2, low: 9.4, close: 10, adjclose: 9.9, volume: 1200 },
        { d: DAY, open: 10.2, high: 11, low: 10, close: 10.8, adjclose: 10.7, volume: 1500 }
      ],
      events: [
        { type: "split", d: DAY, numerator: 2, denominator: 1, splitRatio: "2:1" },
        { type: "dividend", d: DAY, amount: 0.25 }
      ]
    }));

    const result = await fetchDailyPrice(db, "AAPL", DAY, { transport, now: NOW });
    assert.equal(result.state, "priced");

    const bars = db.prepare("SELECT * FROM price_bars WHERE ticker = 'AAPL' ORDER BY d").all();
    assert.equal(bars.length, 2);
    assert.deepEqual(
      { open: bars[1].open, high: bars[1].high, low: bars[1].low, close: bars[1].close, adjclose: bars[1].adjclose, volume: bars[1].volume },
      { open: 10.2, high: 11, low: 10, close: 10.8, adjclose: 10.7, volume: 1500 }
    );
    assert.equal(bars[1].retrieved_at, NOW.toISOString());
    assert.equal(bars[1].source, "yahoo");
    const events = JSON.parse(bars[1].events_json);
    assert.deepEqual(events.map((e) => e.type), ["split", "dividend"]);
    assert.equal(bars[0].events_json, "[]");
  } finally {
    db.close();
  }
});

test("a second same-day fetch reuses the cache instead of calling the transport", async () => {
  const db = liveDb();
  try {
    const transport = fakeTransport(() => ({ ok: true, bars: [{ d: DAY, close: 10 }], events: [] }));
    const first = await fetchDailyPrice(db, "AAPL", DAY, { transport, now: NOW });
    const second = await fetchDailyPrice(db, "AAPL", DAY, { transport, now: new Date("2026-12-10T23:50:00.000Z") });

    assert.equal(first.state, "priced");
    assert.equal(second.state, "cached");
    assert.equal(second.bar.close, 10);
    assert.equal(transport.calls.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM price_bars").get().n, 1);
  } finally {
    db.close();
  }
});

test("an absent bar records an unpriced day, visible and not filled with the previous close", async () => {
  const db = liveDb();
  try {
    const transport = fakeTransport(() => ({
      ok: true,
      bars: [{ d: "2026-12-09", close: 9.75 }],
      events: []
    }));

    const first = await fetchDailyPrice(db, "AAPL", DAY, { transport, now: NOW });
    assert.equal(first.state, "unpriced");
    assert.equal(first.reason, "absent_bar");
    assert.equal(rawClose(db, "AAPL", DAY), null, "no invented fill");
    assert.equal(rawClose(db, "AAPL", "2026-12-09"), 9.75);

    const second = await fetchDailyPrice(db, "AAPL", DAY, { transport, now: NOW });
    assert.equal(second.state, "cached_unpriced");
    assert.equal(transport.calls.length, 1, "the negative result is cached too");

    assert.equal(getUnpricedDay(db, "AAPL", DAY).reason, "absent_bar");
    assert.equal(priceHealth(db).unpriced_days, 1);
  } finally {
    db.close();
  }
});

test("a transport failure marks the day unpriced and the rest of the pass continues", async () => {
  const db = liveDb();
  try {
    addUniverse(db, "0000000001", "AAA");
    addUniverse(db, "0000000002", "BBB");
    const transport = fakeTransport((ticker) => {
      if (ticker === "AAA") return { ok: false, reason: "fetch_failed" };
      return { ok: true, bars: [{ d: DAY, close: 20 }], events: [] };
    });

    const report = await priceUniverse(db, { transport, now: NOW });
    assert.equal(report.unpriced, 1);
    assert.equal(report.priced, 1);
    assert.equal(getUnpricedDay(db, "AAA", DAY).reason, "fetch_failed");
    assert.equal(rawClose(db, "BBB", DAY), 20);
  } finally {
    db.close();
  }
});

test("a 404 is an unpriced day, not a thrown job", async () => {
  const db = liveDb();
  try {
    const transport = fakeTransport(() => ({ ok: false, reason: "not_found" }));
    const result = await fetchDailyPrice(db, "GONE", DAY, { transport, now: NOW });
    assert.equal(result.state, "unpriced");
    assert.equal(result.reason, "not_found");
  } finally {
    db.close();
  }
});

test("the transport backs off and retries a throttled request", async () => {
  let calls = 0;
  const sleeps = [];
  const transport = createYahooTransport({
    fetchImpl: async () => {
      calls += 1;
      return calls === 1 ? fakeResponse({}, 429) : fakeResponse(chart("AAPL", [{ d: DAY, close: 190 }]));
    },
    paceMs: 100,
    sleep: async (ms) => { sleeps.push(ms); }
  });

  const result = await transport.getDailyBars("AAPL");
  assert.equal(result.ok, true);
  assert.equal(calls, 2);
  assert.ok(sleeps.some((ms) => ms >= 100), "the retry waits before trying again");
});

test("splits adjust share counts and ledger value while returns use raw closes", async () => {
  const db = liveDb();
  try {
    upsertPriceBar(db, { ticker: "AAPL", d: "2026-12-08", close: 100, adjclose: 50, retrieved_at: NOW.toISOString(), events: [] });
    upsertPriceBar(db, {
      ticker: "AAPL", d: "2026-12-09", close: 50, adjclose: 50, retrieved_at: NOW.toISOString(),
      events: [{ type: "split", d: "2026-12-09", numerator: 2, denominator: 1 }]
    });
    upsertPriceBar(db, { ticker: "AAPL", d: DAY, close: 51, adjclose: 51, retrieved_at: NOW.toISOString(), events: [] });

    assert.equal(splitAdjustedShares(db, { ticker: "AAPL", shares: 10, from: "2026-12-08", to: DAY }), 20);
    assert.equal(marketValue(db, { ticker: "AAPL", shares: 10, from: "2026-12-08", at: DAY }), 20 * 51);
    assert.ok(Math.abs(returnBetween(db, { ticker: "AAPL", from: "2026-12-08", to: DAY }) - 0.02) < 1e-9);
    assert.equal(rawClose(db, "AAPL", DAY), 51, "the raw close stays raw");
    assert.equal(db.prepare("SELECT close FROM price_bars WHERE ticker='AAPL' AND d='2026-12-09'").get().close, 50);
  } finally {
    db.close();
  }
});

test("delisted names stop fetching and keep the bars already stored", async () => {
  const db = liveDb();
  try {
    addUniverse(db, "0000000001", "AAA");
    addUniverse(db, "0000000002", "BBB");
    const transport = fakeTransport((ticker) => ({ ok: true, bars: [{ d: DAY, close: 10 }], events: [] }));
    await priceUniverse(db, { transport, now: NOW });

    delistUniverseNotIn(db, ["0000000001"], NOW.toISOString());
    transport.calls.length = 0;
    const report = await priceUniverse(db, { transport, now: new Date("2026-12-11T22:30:00.000Z") });

    assert.deepEqual(transport.calls, ["AAA"]);
    assert.equal(report.skipped, 1);
    assert.equal(rawClose(db, "BBB", DAY), 10, "history survives delisting");
  } finally {
    db.close();
  }
});

test("the desk meta exposes price freshness and the unpriced count, and the SPA renders them", async () => {
  const db = liveDb();
  const transport = fakeTransport(() => ({ ok: true, bars: [{ d: "2026-12-09", close: 10 }], events: [] }));
  await fetchDailyPrice(db, "AAPL", DAY, { transport, now: NOW });
  const { server, base } = await serve(db);
  try {
    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.status, 200);
    assert.equal(meta.json.prices.unpriced_days, 1);
    assert.equal(meta.json.prices.last_retrieved_at, NOW.toISOString());
    assert.equal(meta.json.prices.latest_bar_date, "2026-12-09");

    const app = await (await fetch(`${base}/app.js`)).text();
    assert.match(app, /unpriced days/);
    assert.match(app, /prices updated/);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("stored signals carry shares, price, value and an explicit fallback flag", () => {
  const db = liveDb();
  try {
    const at = NOW.toISOString();
    upsertPriceBar(db, { ticker: "AAA", d: "2026-12-09", close: 12.5, adjclose: 12.5, retrieved_at: at, events: [] });

    const base = `<ownershipDocument><documentType>4</documentType><periodOfReport>2026-12-09</periodOfReport>
      <issuer><issuerCik>0000000001</issuerCik><issuerName>Alpha</issuerName><issuerTradingSymbol>AAA</issuerTradingSymbol></issuer>
      <reportingOwner><reportingOwnerId><rptOwnerCik>0000009999</rptOwnerCik><rptOwnerName>Jane Doe</rptOwnerName></reportingOwnerId>
      <reportingOwnerRelationship><isOfficer>1</isOfficer><officerTitle>CEO</officerTitle></reportingOwnerRelationship></reportingOwner>
      <nonDerivativeTable><nonDerivativeTransaction><securityTitle><value>Common</value></securityTitle>
      <transactionDate><value>2026-12-09</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding>
      <transactionAmounts><transactionShares><value>100</value></transactionShares>%PRICE%<transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>1000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>`;
    const priced = base.replace("%PRICE%", "<transactionPricePerShare><value>10</value></transactionPricePerShare>");
    const unpriced = base.replace("%PRICE%", "");

    storeFiling(db, { accession: "0000000001-26-000001", cik: "0000000001", ticker: "AAA", formType: "4", filedAt: at, fetchedAt: at, rawXml: priced });
    storeFiling(db, { accession: "0000000001-26-000002", cik: "0000000001", ticker: "AAA", formType: "4", filedAt: at, fetchedAt: at, rawXml: unpriced });

    const reported = db.prepare("SELECT * FROM signals WHERE accession = '0000000001-26-000001'").get();
    assert.equal(reported.shares, 100);
    assert.equal(reported.price_usd, 10);
    assert.equal(reported.value_usd, 1000);
    assert.equal(reported.price_fallback, 0);

    const fellBack = db.prepare("SELECT * FROM signals WHERE accession = '0000000001-26-000002'").get();
    assert.equal(fellBack.price_usd, 12.5, "the cached raw close fills a missing reported price");
    assert.equal(fellBack.value_usd, 1250);
    assert.equal(fellBack.price_fallback, 1);
  } finally {
    db.close();
  }
});

test("both modes gain the transaction-value columns", () => {
  for (const mode of ["demo", "live"]) {
    const db = openDb(":memory:", { mode });
    try {
      const columns = db.prepare("PRAGMA table_info(signals)").all().map((r) => r.name);
      for (const column of ["shares", "price_usd", "value_usd", "price_fallback"]) {
        assert.ok(columns.includes(column), `${mode}: ${column}`);
      }
    } finally {
      db.close();
    }
  }
});
