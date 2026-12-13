// A fake source is the proof that the jobs are source-agnostic: one adapter, no job edits, and both
// nightly and backfill run it through the same intake seam. Its subject is a ticker, not a CIK, so
// the source cursor has no CIK either. An unreadable document is typed `needs_ocr` before any real
// parser exists.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { runBackfill } from "../src/run-backfill.js";
import { advanceSourceCursor, ingestSignal, sourceCursor, upsertInboxRow, upsertIssuerStub } from "../src/repo.js";
import { sourceFields } from "../src/sources/contract.js";

const OPEN = new Date("2026-12-10T22:00:00Z");
const AT = OPEN.toISOString();
const iso = (days) => new Date(OPEN.getTime() - days * 86_400_000).toISOString();

const descriptor = {
  id: "fake-wire",
  lens: "insiders",
  provenance_floor: 0.6,
  lag_kind: "disclosure",
  eligibility_rule: "always",
  reliability_discount: 0,
  expected_move: 0.03,
  cadence: "daily",
  kinds: ["open_market_buy"],
  strength_model: "value_role",
  half_life: 21,
  relationship_discount: 1
};

function makeFake({ empty = false, ocr = false } = {}) {
  const calls = [];
  return {
    calls,
    descriptor,
    document: { kind: "text" },
    async discover({ members, mode }) {
      if (empty) return { polled: 0, throttled: false, subjects: [], extra: [] };
      const subjects = members.map((member) => ({
        subject: member.ticker,
        issuer: { ...member, cik: "", ticker: member.ticker },
        groups: [{
          pageIndex: 0,
          pagesTotal: 1,
          candidates: [{
            source_id: descriptor.id,
            external_id: `${mode.toUpperCase()}-${member.ticker}`,
            subject: member.ticker,
            issuer: { cik: "", ticker: member.ticker, name: member.name },
            form: "wire",
            accepted_at: mode === "backfill" ? iso(60) : iso(1),
            report_date: mode === "backfill" ? iso(60).slice(0, 10) : null
          }]
        }]
      }));
      return { polled: subjects.length, throttled: false, subjects, extra: [] };
    },
    async fetch(transport, candidate) {
      calls.push({ kind: "fetch", externalId: candidate.external_id });
      return { bytes: Buffer.from(`wire:${candidate.external_id}`), name: `${candidate.external_id}.txt`, url: null };
    },
    parse() { return { ok: true }; },
    store(db, record) {
      const item = record.candidate;
      const fields = sourceFields(record.source);
      upsertIssuerStub(db, { ticker: item.issuer.ticker, name: item.issuer.name, cik: item.issuer.cik });
      if (ocr) {
        upsertInboxRow(db, {
          accession: item.external_id, cik: item.issuer.cik, ticker: item.issuer.ticker,
          formType: item.form, filedAt: item.accepted_at, fetchedAt: record.fetchedAt,
          rawPath: record.rawPath, rawSha256: record.rawSha256, sourceUrl: record.sourceUrl,
          sourceId: fields.source_id, provenanceFloor: fields.provenance_floor
        }, "needs_ocr");
        return { state: "needs_ocr", rejection: { code: "needs_ocr", message: "no text layer" }, row_keys: [] };
      }
      upsertInboxRow(db, {
        accession: item.external_id, cik: item.issuer.cik, ticker: item.issuer.ticker,
        formType: item.form, filedAt: item.accepted_at, fetchedAt: record.fetchedAt,
        rawPath: record.rawPath, rawSha256: record.rawSha256, sourceUrl: record.sourceUrl,
        sourceId: fields.source_id, provenanceFloor: fields.provenance_floor
      }, "parsed");
      ingestSignal(db, {
        external_id: item.external_id,
        row_key: item.external_id,
        accession: item.external_id,
        ticker: item.issuer.ticker,
        lens: record.source.lens,
        kind: "open_market_buy",
        direction: "bullish",
        title: `Wire purchase ${item.issuer.ticker}`,
        detail: "Fake wire row.",
        strength: 3,
        informed_at: item.accepted_at,
        observed_at: item.accepted_at,
        source_kind: record.source.id,
        source_ref: item.external_id,
        source_url: record.sourceUrl ?? "https://example.test/wire",
        excerpt: "wire row",
        provenance_quality: 0.5,
        crowding: 0.1,
        price_at_disclosure: 10,
        price_usd: 10,
        shares: 10,
        value_usd: 100,
        informed_at: item.accepted_at,
        source: "live",
        calibration: record.calibration,
        calibration_run: record.calibrationRun,
        ingest_run_id: record.ingestRunId,
        ...sourceFields(record.source)
      });
      return { state: "parsed", rejection: null, row_keys: [item.external_id] };
    },
    documentUrl(candidate) { return `https://example.test/${candidate.external_id}`; },
    actorKey(actor) { return `wire:${actor.name}`; }
  };
}

function liveDb(tickers = ["WIRE"]) {
  const db = openDb(":memory:", { mode: "live" });
  const add = (ticker) => db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(NULL, ?, ?, 'Nasdaq', 'committed', ?, ?)`).run(ticker, `${ticker} Inc`, AT, AT);
  for (const ticker of tickers) add(ticker);
  return db;
}

test("the same external id can exist once per source, and rerunning one source updates its own row", async () => {
  const db = liveDb();
  try {
    const base = {
      external_id: "SHARED-1", row_key: "SHARED-1", ticker: "WIRE", lens: "insiders",
      kind: "open_market_buy", direction: "bullish", title: "t", detail: "d", strength: 3,
      informed_at: AT, observed_at: AT, source_kind: "fake", source_ref: "SHARED-1",
      source_url: "https://example.test/x", excerpt: "x", provenance_quality: 1, crowding: 0.1,
      price_at_disclosure: 10, price_usd: 10, shares: 10, value_usd: 100, source: "live"
    };
    upsertIssuerStub(db, { ticker: "WIRE", name: "WIRE Inc", cik: "" });
    ingestSignal(db, { ...base, source_id: "fake-wire", row_key: "fake-wire:SHARED-1" });
    ingestSignal(db, { ...base, source_id: "other-wire", row_key: "other-wire:SHARED-1" });
    ingestSignal(db, { ...base, source_id: "fake-wire", row_key: "fake-wire:SHARED-1", title: "updated" });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 2);
    assert.equal(db.prepare("SELECT title FROM signals WHERE source_id = 'fake-wire'").get().title, "updated");
  } finally {
    db.close();
  }
});

test("nightly runs a fake source with no job edits and carries its source and floor", async () => {
  const db = liveDb();
  const fake = makeFake();
  try {
    const report = await runDaily(db, { sources: [fake], transport: {}, now: OPEN, rawDir: null });
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 1);
    assert.equal(report.filings_fetched, 1);

    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.source_id, "fake-wire");
    assert.equal(signal.provenance_floor, 0.6);
    assert.equal(signal.eligibility_rule, "always");
    assert.equal(db.prepare("SELECT source_id, provenance_floor FROM filings_inbox").get().source_id, "fake-wire");

    const cursor = db.prepare("SELECT * FROM ingest_cursors").get();
    assert.equal(cursor.source_id, "fake-wire");
    assert.equal(cursor.cik, "WIRE", "the cursor subject is not a CIK");
    assert.equal(cursor.last_accession, "NIGHTLY-WIRE");
  } finally {
    db.close();
  }
});

test("backfill runs the same fake source unchanged and marks the row calibration", async () => {
  const db = liveDb();
  const fake = makeFake();
  try {
    const report = await runBackfill(db, { sources: [fake], transport: {}, now: OPEN, rawDir: null, log: () => {} });
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 1);

    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.source_id, "fake-wire");
    assert.equal(signal.calibration, 1);
    assert.equal(db.prepare("SELECT source_id, cik FROM backfill_progress").get().source_id, "fake-wire");
    assert.equal(db.prepare("SELECT source_id, cik FROM backfill_progress").get().cik, "WIRE");
  } finally {
    db.close();
  }
});

test("an empty discovery stores nothing and leaves the cursor and progress alone", async () => {
  const db = liveDb();
  const fake = makeFake({ empty: true });
  try {
    advanceSourceCursor(db, "fake-wire", "WIRE", { externalId: "OLD", accepted_at: iso(5), at: AT });
    const report = await runDaily(db, { sources: [fake], transport: {}, now: OPEN, rawDir: null });
    assert.equal(report.status, "ok");
    assert.equal(report.issuers_polled, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    assert.equal(sourceCursor(db, "fake-wire", "WIRE").last_accession, "OLD");

    const backfill = await runBackfill(db, { sources: [fake], transport: {}, now: OPEN, rawDir: null, log: () => {} });
    assert.equal(backfill.status, "ok");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress").get().n, 0);
  } finally {
    db.close();
  }
});

test("a needs_ocr document is typed and counted by both callers before any parser returns it", async () => {
  const db = liveDb();
  const fake = makeFake({ ocr: true });
  try {
    const night = await runDaily(db, { sources: [fake], transport: {}, now: OPEN, rawDir: null });
    assert.equal(night.status, "ok");
    assert.equal(night.needs_ocr, 1);
    assert.equal(night.rejects, 0);
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "needs_ocr");
    assert.equal(sourceCursor(db, "fake-wire", "WIRE").last_accession, "NIGHTLY-WIRE");

    db.prepare("DELETE FROM ingest_cursors").run();
    const backfill = await runBackfill(db, { sources: [fake], transport: {}, now: OPEN, rawDir: null, log: () => {} });
    assert.equal(backfill.status, "ok");
    assert.equal(backfill.needs_ocr, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress WHERE finished_at IS NOT NULL").get().n, 1);
  } finally {
    db.close();
  }
});

