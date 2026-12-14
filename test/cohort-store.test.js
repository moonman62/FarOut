// The store keeps the observation before the percentile looks at it, hangs a root read on the front
// contract, and only fires once the floor is cleared.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { descriptor, parse, store } from "../src/sources/cftc-cot.js";
import { upsertContractStub, upsertCotObservation } from "../src/repo.js";

const ZIP = readFileSync(fileURLToPath(new URL("./fixtures/cot/f_year.zip", import.meta.url)));

function record(db, day = "2026-12-11") {
  return {
    candidate: { external_id: day, subject: "publication", form: "CFTC-COT", accepted_at: `${day}T20:30:00.000Z` },
    source: { ...descriptor },
    parsed: parse(ZIP, { external_id: day }, { db }),
    fetchedAt: `${day}T21:00:00.000Z`, rawPath: null, rawSha256: null, sourceUrl: "https://www.cftc.gov/x.zip"
  };
}

/** 100 weeks of a flat 10% dealer-short book, ending the week before the fixture's oldest row. */
function seedHistory(db) {
  // Ends the week before the fixture starts, so the stored cursor never filters the fixture out.
  const end = Date.parse("2026-11-17T00:00:00Z");
  for (let index = 0; index < 100; index++) {
    const day = new Date(end - (99 - index) * 7 * 86_400_000).toISOString().slice(0, 10);
    upsertCotObservation(db, "GC", day, "swap", { long: 450, short: 550, oi: 1000, units: "ounces" });
    upsertCotObservation(db, "GC", day, "m_money", { long: 500, short: 500, oi: 1000, units: "ounces" });
  }
}

test("with no history the legs are held and the note says so", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26", firstNoticeDay: "2026-11-30" });
    store(db, record(db));
    const note = db.prepare("SELECT note FROM filings_inbox WHERE accession = '2026-12-11'").get().note;
    assert.match(note, /held under the 100-observation floor/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  } finally {
    db.close();
  }
});

test("past the floor an extreme book fires on the front contract with both dates", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26", firstNoticeDay: "2026-11-30" });
    seedHistory(db);
    store(db, record(db));
    const signal = db.prepare("SELECT ticker, kind, informed_at, observed_at, anticipatory, ratio FROM signals ORDER BY informed_at ASC, id ASC").get();
    assert.ok(signal, "gold's dealer book is 58% short against a 10% line");
    assert.equal(signal.ticker, "GCZ26", "hung on the front contract");
    assert.equal(signal.kind, "dealer_net_short_extreme");
    assert.equal(signal.informed_at, "2026-11-24", "informed at the as-of Tuesday");
    assert.equal(signal.observed_at, "2026-12-11T20:30:00.000Z", "observed at the Friday publication");
    assert.equal(signal.anticipatory, 1);
    assert.ok(signal.ratio > 1);
  } finally {
    db.close();
  }
});

test("a root with no live contract is counted, not stored blind", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    seedHistory(db);
    store(db, record(db));
    const note = db.prepare("SELECT note FROM filings_inbox WHERE accession = '2026-12-11'").get().note;
    assert.match(note, /row\(s\) with no live contract/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  } finally {
    db.close();
  }
});
