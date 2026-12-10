// Historical price windows for the backfill: Yahoo's chart endpoint takes one `range` at most one
// year wide, so a historical window is requested as explicit, bounded period chunks and the
// covered ranges are remembered so a resume does not refetch them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { chunkRange, ensurePriceHistory, yahooChartUrl } from "../src/prices.js";
import { rawClose } from "../src/repo.js";

const NOW = new Date("2026-12-10T22:00:00.000Z");
const DAY_MS = 86_400_000;

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** A fake transport that answers every requested day with a close of 10 and records the spans. */
function fakeTransport() {
  const calls = [];
  return {
    calls,
    async getDailyBars(ticker, span = {}) {
      calls.push({ ticker, ...span });
      if (span.fail) return { ok: false, reason: "fetch_failed" };
      const bars = [];
      for (let d = span.from; d <= span.to; d = addDays(d, 1)) {
        const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
        if (weekday !== 0 && weekday !== 6) bars.push({ d, close: 10, adjclose: 10 });
      }
      return { ok: true, bars, events: [] };
    }
  };
}

test("a historical range is split into bounded, consecutive chunks under the one-year cap", () => {
  const chunks = chunkRange("2025-12-10", "2026-01-05", 10);
  assert.ok(chunks.length >= 3);
  assert.equal(chunks[0].from, "2025-12-10");
  assert.equal(chunks.at(-1).to, "2026-01-05");
  for (let i = 0; i < chunks.length; i++) {
    assert.ok(daysBetween(chunks[i].from, chunks[i].to) <= 10, "each chunk stays inside the bound");
    if (i) assert.equal(chunks[i].from, addDays(chunks[i - 1].to, 1), "chunks are consecutive with no gap");
  }
  assert.equal(chunkRange("2025-12-10", "2026-12-10", 4000).length, 2, "the one-year cap wins over a wide bound");
  assert.deepEqual(chunkRange("2026-01-05", "2026-01-05", 10), [{ from: "2026-01-05", to: "2026-01-05" }]);
  assert.deepEqual(chunkRange("2026-01-06", "2026-01-05", 10), []);
});

test("the chart URL uses explicit periods when a span is given, and the default range otherwise", () => {
  const spanned = yahooChartUrl("AAPL", { from: "2025-12-10", to: "2026-01-05" });
  assert.match(spanned, /\/chart\/AAPL\?/);
  assert.match(spanned, /period1=\d+/);
  assert.match(spanned, /period2=\d+/);
  assert.match(spanned, /interval=1d/);
  assert.doesNotMatch(spanned, /range=/);
  const dflt = yahooChartUrl("AAPL");
  assert.match(dflt, /range=1y/);
  assert.doesNotMatch(dflt, /period1/);
});

test("a history window is fetched in chunks, stored and reported", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const transport = fakeTransport();
    const report = await ensurePriceHistory(db, "AAPL", {
      from: "2025-12-10", to: "2026-01-05", transport, now: NOW, chunkDays: 10
    });

    assert.equal(report.ok, true);
    assert.equal(report.failed, 0);
    assert.equal(transport.calls.length, report.chunks);
    assert.deepEqual(transport.calls[0], { ticker: "AAPL", from: "2025-12-10", to: "2025-12-19" });
    assert.equal(transport.calls.at(-1).to, "2026-01-05");
    for (const call of transport.calls) assert.ok(daysBetween(call.from, call.to) <= 10);
    assert.equal(rawClose(db, "AAPL", "2025-12-15"), 10);
    assert.equal(rawClose(db, "AAPL", "2026-01-02"), 10);
    assert.ok(report.bars > 0);
  } finally {
    db.close();
  }
});

test("a covered range is not fetched again on a resume", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const first = fakeTransport();
    await ensurePriceHistory(db, "AAPL", { from: "2025-12-10", to: "2025-12-19", transport: first, now: NOW, chunkDays: 10 });
    assert.equal(first.calls.length, 1);

    const second = fakeTransport();
    const report = await ensurePriceHistory(db, "AAPL", { from: "2025-12-10", to: "2025-12-19", transport: second, now: NOW, chunkDays: 10 });
    assert.equal(second.calls.length, 0, "the stored coverage is reused");
    assert.equal(report.covered, 1);
  } finally {
    db.close();
  }
});

test("a failed chunk is not recorded as covered and is retried next time", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const failing = fakeTransport();
    const original = failing.getDailyBars.bind(failing);
    failing.getDailyBars = async (ticker, span) => original(ticker, { ...span, fail: span.from === "2025-12-10" });
    const first = await ensurePriceHistory(db, "AAPL", {
      from: "2025-12-10", to: "2025-12-29", transport: failing, now: NOW, chunkDays: 10
    });
    assert.equal(first.ok, false);
    assert.equal(first.failed, 1);

    const retry = fakeTransport();
    await ensurePriceHistory(db, "AAPL", { from: "2025-12-10", to: "2025-12-19", transport: retry, now: NOW, chunkDays: 10 });
    assert.equal(retry.calls.length, 1, "the failed span is requested again");
    assert.equal(rawClose(db, "AAPL", "2025-12-15"), 10);
  } finally {
    db.close();
  }
});
