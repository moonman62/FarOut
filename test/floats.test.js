// The float proxy is the SEC `dei:EntityCommonStockSharesOutstanding` concept: a cover-page share
// count, not a true free float. The parser is the public seam — a body with no usable observation
// must stay null so the short gate stays named-unknown instead of reading a zero.
//
// The refresh pass is resumable and cached: a name refreshed inside 30 days costs no request, and an
// interrupted run continues from the names it has not done.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { parseSharesOutstanding, refreshFloats } from "../src/floats.js";
import { staleFloatTargets, upsertIssuerStub } from "../src/repo.js";

const NOW = new Date("2026-12-13T12:00:00.000Z");

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  const at = NOW.toISOString();
  for (const [cik, ticker, name] of [
    ["0000000001", "AAA", "A Co"],
    ["0000000002", "BBB", "B Co"],
    ["0000000003", "CCC", "C Co"]
  ]) {
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES(?, ?, ?, 'NYSE', 'committed', ?, ?)`).run(cik, ticker, name, at, at);
    db.prepare(`INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares,
      avg_volume, price, price_5d_ago, description)
      VALUES(?, ?, 'Financials', 'Insurance', ?, 1, 0, 0, 100, 100, 'test')`).run(ticker, name, cik);
  }
  return db;
}

const concept = (shares, end = "2026-11-15") => ({
  cik: 1,
  taxonomy: "dei",
  tag: "EntityCommonStockSharesOutstanding",
  units: { shares: [{ end, val: shares, filed: "2026-11-20", form: "10-Q", fy: 2026, fp: "Q3" }] }
});

function fakeTransport(bodies) {
  const calls = [];
  return {
    calls,
    async companyConcept(cik) {
      calls.push(cik);
      const body = bodies.get(cik);
      return typeof body === "function" ? body() : body ?? null;
    }
  };
}

function withDb(fn) {
  const db = liveDb();
  return Promise.resolve(fn(db)).finally(() => db.close());
}

test("the latest positive share count wins and a body without one is null", () => {
  const latest = concept(0, "2026-12-01");
  latest.units.shares = [
    { end: "2026-10-01", val: 2_000_000, filed: "2026-10-05" },
    { end: "2026-11-15", val: 3_000_000, filed: "2026-11-20" }
  ];
  assert.deepEqual(parseSharesOutstanding(latest), {
    shares: 3_000_000, as_of: "2026-11-15", filed: "2026-11-20"
  });
  assert.equal(parseSharesOutstanding({ units: { shares: [] } }), null);
  assert.equal(parseSharesOutstanding({ units: { shares: [{ end: "2026-11-15", val: 0 }] } }), null);
  assert.equal(parseSharesOutstanding({ units: {} }), null);
  assert.equal(parseSharesOutstanding(null), null);
  assert.equal(parseSharesOutstanding({ units: { shares: [{ end: "not-a-date", val: 5 }] } }), null);
});

test("a refresh fills the zero float and records its fetched date, then skips it for 30 days", async () => {
  await withDb(async (db) => {
    const transport = fakeTransport(new Map([
      ["0000000001", concept(4_000_000)],
      ["0000000002", concept(4_100_000)],
      ["0000000003", concept(4_200_000)]
    ]));
    const report = await refreshFloats(db, { transport, now: NOW });

    assert.equal(report.fetched, 3);
    const row = db.prepare("SELECT float_shares, float_fetched_at, sector FROM issuers WHERE ticker = 'AAA'").get();
    assert.equal(row.float_shares, 4_000_000);
    assert.equal(row.float_fetched_at, NOW.toISOString());
    assert.equal(row.sector, "Financials", "a populated row keeps its sector");
    assert.deepEqual(transport.calls, ["0000000001", "0000000002", "0000000003"]);

    const again = await refreshFloats(db, { transport, now: new Date("2026-12-20T12:00:00.000Z") });
    assert.equal(again.fetched, 0, "a fresh cache costs no request");
    assert.deepEqual(transport.calls, ["0000000001", "0000000002", "0000000003"], "nothing refreshed is retried");
  });
});

test("a cache older than 30 days is retried, and an interrupted run resumes", async () => {
  await withDb(async (db) => {
    db.prepare("UPDATE issuers SET float_shares = 9, float_fetched_at = '2026-11-01T00:00:00.000Z' WHERE ticker = 'AAA'").run();
    const transport = fakeTransport(new Map([
      ["0000000001", concept(5_000_000)],
      ["0000000002", concept(6_000_000)],
      ["0000000003", concept(7_000_000)]
    ]));

    assert.deepEqual(staleFloatTargets(db, { now: NOW }).map((row) => row.ticker), ["AAA", "BBB", "CCC"]);
    const first = await refreshFloats(db, { transport, now: NOW, limit: 2 });
    assert.equal(first.fetched, 2);
    assert.deepEqual(transport.calls, ["0000000001", "0000000002"], "the run stops at its limit");

    const resumed = await refreshFloats(db, { transport, now: NOW });
    assert.deepEqual(transport.calls, ["0000000001", "0000000002", "0000000003"], "the cached pair is skipped");
    assert.equal(resumed.fetched, 1);
  });
});

test("a missing or malformed concept leaves the float unknown, never zero", async () => {
  await withDb(async (db) => {
    const transport = fakeTransport(new Map([
      ["0000000001", null],
      ["0000000002", { units: { shares: [{ end: "2026-11-15", val: "nope" }] } }],
      ["0000000003", () => { throw new Error("HTTP 500"); }]
    ]));
    const report = await refreshFloats(db, { transport, now: NOW });
    assert.equal(report.missing, 1);
    assert.equal(report.malformed, 1);
    assert.equal(report.failed, 1);
    for (const ticker of ["AAA", "BBB", "CCC"]) {
      const row = db.prepare("SELECT float_shares, float_fetched_at FROM issuers WHERE ticker = ?").get(ticker);
      assert.equal(row.float_shares, 0, `${ticker} stays unknown`);
      assert.equal(row.float_fetched_at, null, `${ticker} is retried next run`);
    }
  });
});

test("a known float is used against the gate and named as a proxy", async () => {
  await withDb(async (db) => {
    db.prepare("UPDATE issuers SET float_shares = 20_000_000 WHERE ticker = 'AAA'").run();
    const transport = fakeTransport(new Map([["0000000001", concept(4_000_000)]]));
    const report = await refreshFloats(db, { transport, now: NOW });
    assert.equal(report.fetched, 1);
    assert.equal(db.prepare("SELECT float_shares FROM issuers WHERE ticker = 'AAA'").get().float_shares, 4_000_000);
  });
});

test("a stub upsert keeps a real float, and replaces a zero when one is supplied", () => {
  const db = liveDb();
  try {
    upsertIssuerStub(db, { ticker: "AAA", name: "A Co", cik: "0000000001", floatShares: 1_000 });
    assert.equal(db.prepare("SELECT float_shares FROM issuers WHERE ticker = 'AAA'").get().float_shares, 1_000);

    upsertIssuerStub(db, { ticker: "AAA", name: "A Co", cik: "0000000001" });
    assert.equal(db.prepare("SELECT float_shares FROM issuers WHERE ticker = 'AAA'").get().float_shares, 1_000,
      "a stub without a value never zeroes the real one");

    db.prepare("UPDATE issuers SET float_shares = 0, float_fetched_at = NULL WHERE ticker = 'AAA'").run();
    upsertIssuerStub(db, {
      ticker: "AAA", name: "A Co", cik: "0000000001", floatShares: 2_000,
      floatFetchedAt: NOW.toISOString()
    });
    const row = db.prepare("SELECT float_shares, float_fetched_at FROM issuers WHERE ticker = 'AAA'").get();
    assert.equal(row.float_shares, 2_000);
    assert.equal(row.float_fetched_at, NOW.toISOString());
  } finally {
    db.close();
  }
});
