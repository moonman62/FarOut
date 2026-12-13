// A fake structural source is the proof the jobs need no actor and no FINRA/OCC module: one adapter
// with a positioning descriptor and a ticker subject runs through the same intake seam for both the
// nightly and the calibration backfill. Its rows carry dates, a ratio and days-to-cover.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { runBackfill } from "../src/run-backfill.js";
import { getSignal, ingestSignal, sourceCursor, upsertInboxRow, upsertIssuerStub } from "../src/repo.js";
import { deriveStrength, scoreSignal } from "../src/scoring.js";
import { sourceFields } from "../src/sources/contract.js";
import { LIVE_METHODOLOGY_VERSION } from "../src/config.js";

const OPEN = new Date("2026-12-10T22:00:00Z");
const AT = OPEN.toISOString();
const iso = (days) => new Date(OPEN.getTime() - days * 86_400_000).toISOString();
const day = (days) => iso(days).slice(0, 10);

const descriptor = {
  id: "fake-structural",
  label: "Fake structural print",
  lens: "positioning",
  provenance_floor: 0.7,
  lag_kind: "periodic",
  eligibility_rule: "corroborated_or_high",
  reliability_discount: 0.3,
  expected_move: 0.07,
  cadence: "weekly",
  kinds: ["unusual_put_volume"],
  strength_model: "ratio_tiers",
  half_life: 7,
  relationship_discount: 1,
  ratio_tiers: [4, 6, 8, 12]
};

function makeFake() {
  return {
    descriptor,
    document: { kind: "json" },
    async discover({ mode }) {
      const settlement = mode === "backfill" ? day(60) : day(7);
      const publication = mode === "backfill" ? iso(53) : iso(1);
      const candidate = {
        source_id: descriptor.id,
        external_id: `${mode.toUpperCase()}-TEST`,
        subject: "TEST",
        ticker: "TEST",
        accepted_at: publication,
        settlement_date: settlement,
        ratio: 8
      };
      return {
        polled: 1,
        throttled: false,
        subjects: [{ subject: "TEST", groups: [{ pageIndex: 0, pagesTotal: 1, candidates: [candidate] }] }],
        extra: []
      };
    },
    async fetch(_transport, candidate) {
      return { bytes: Buffer.from(JSON.stringify({ ratio: candidate.ratio })), name: `${candidate.external_id}.json`, url: null };
    },
    parse() { return { ok: true }; },
    store(db, record) {
      const item = record.candidate;
      const fields = sourceFields(record.source);
      upsertIssuerStub(db, { ticker: item.ticker, name: "Test Co", cik: "" });
      upsertInboxRow(db, {
        accession: item.external_id, cik: "", ticker: item.ticker, formType: "PUT",
        filedAt: item.accepted_at, fetchedAt: record.fetchedAt, rawPath: record.rawPath,
        rawSha256: record.rawSha256, sourceUrl: record.sourceUrl ?? null,
        sourceId: fields.source_id, provenanceFloor: fields.provenance_floor
      }, "parsed");
      const signal = {
        external_id: item.external_id,
        row_key: item.external_id,
        ticker: item.ticker,
        lens: record.source.lens,
        kind: "unusual_put_volume",
        direction: "bearish",
        title: "Unusual put volume",
        detail: "Fake structural print.",
        strength: 1,
        informed_at: item.settlement_date,
        observed_at: item.accepted_at,
        publication_date: item.accepted_at.slice(0, 10),
        settlement_date: item.settlement_date,
        ratio: item.ratio,
        days_to_cover: 999.99,
        source_kind: "options",
        source_ref: "PUT",
        source_url: record.sourceUrl ?? "https://example.test/put",
        excerpt: "put row",
        provenance_quality: 0.7,
        crowding: 0.1,
        price_at_disclosure: 10,
        price_usd: 10,
        source: "live",
        calibration: record.calibration ? 1 : 0,
        calibration_run: record.calibrationRun ?? null,
        ingest_run_id: record.ingestRunId ?? null,
        ...sourceFields(record.source)
      };
      signal.strength = deriveStrength(signal).strength;
      ingestSignal(db, signal);
      return { state: "parsed", rejection: null, row_keys: [signal.external_id] };
    },
    documentUrl(candidate) { return `https://example.test/${candidate.external_id}`; },
    actorKey() { return null; }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  const at = AT;
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(NULL, 'TEST', 'Test Co', 'Nasdaq', 'committed', ?, ?)`).run(at, at);
  return db;
}

function assertStructuralRow(signal) {
  assert.equal(signal.actor_id, null, "a structural print needs no actor");
  assert.equal(signal.kind, "unusual_put_volume");
  assert.equal(signal.lens, "positioning");
  assert.equal(signal.strength, 4, "strength derives from the ratio tiers");
  assert.equal(signal.publication_date.length, 10);
  assert.equal(signal.settlement_date.length, 10);
  assert.equal(signal.ratio, 8);
  assert.equal(signal.days_to_cover, 999.99);
  assert.equal(signal.source_id, descriptor.id);
  assert.equal(signal.eligibility_rule, "corroborated_or_high");
}

test("nightly runs a no-actor structural source without a job edit", async () => {
  const db = liveDb();
  try {
    const report = await runDaily(db, { sources: [makeFake()], transport: {}, now: OPEN, rawDir: null });
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 1);
    assertStructuralRow(getSignal(db, db.prepare("SELECT id FROM signals").get().id));
    assert.equal(sourceCursor(db, descriptor.id, "TEST").last_accession, "NIGHTLY-TEST");

    const scored = scoreSignal(getSignal(db, 1), null, OPEN, 10, { version: LIVE_METHODOLOGY_VERSION });
    assert.equal(scored.inIndex, true, "index-eligible alone");
    assert.equal(scored.weight > 0, true);
  } finally {
    db.close();
  }
});

test("backfill runs the same structural source unchanged and marks it calibration", async () => {
  const db = liveDb();
  try {
    const report = await runBackfill(db, {
      sources: [makeFake()], transport: {}, now: OPEN, rawDir: null, notesPath: null, log: () => {}
    });
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 1);
    const signal = getSignal(db, db.prepare("SELECT id FROM signals").get().id);
    assertStructuralRow(signal);
    assert.equal(signal.calibration, true);
    const progress = db.prepare("SELECT source_id, cik FROM backfill_progress").get();
    assert.equal(progress.source_id, descriptor.id);
    assert.equal(progress.cik, "TEST", "the cursor subject is a ticker, not a CIK");
  } finally {
    db.close();
  }
});
