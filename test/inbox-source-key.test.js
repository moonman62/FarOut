// The inbox is keyed per source. One accession can exist once per source, a source without a CIK
// keeps a nullable `cik` and its own `subject`, and a retry reads the source and subject from the
// row instead of assuming EDGAR.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { intakeCandidate } from "../src/intake.js";
import { retryFiling } from "../src/retry.js";
import { startIngestRun } from "../src/repo.js";
import { inboxRow, inboxState, markAccessionDeleted, restoreAccession, retryRejectedFiling, setInboxSupersededBy, sourceCursor, upsertInboxRow, advanceSourceCursor } from "../src/repo.js";
import { registerSource } from "../src/sources/contract.js";

const AT = "2026-12-10T22:00:00.000Z";
const ACCESSION = "20036867";

const withStatus = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

function makeSource(id, { fetchError = null } = {}) {
  return {
    descriptor: {
      id,
      lens: "insiders",
      provenance_floor: 0.75,
      lag_kind: "disclosure",
      eligibility_rule: "always",
      reliability_discount: 0.35,
      expected_move: 0.04,
      cadence: "daily",
      kinds: ["committee_adjacent_buy"],
      strength_model: "band_midpoint",
      half_life: 14,
      relationship_discount: 0.8,
      band_cap: 4,
      band_unknown: 3,
      band_tiers: [50_000]
    },
    document: { kind: "pdf" },
    async discover() { return { polled: 0, subjects: [], extra: [] }; },
    async fetch() {
      if (fetchError) throw fetchError;
      return { bytes: Buffer.from("pdf"), url: null };
    },
    parse() {
      return { ok: false, rejection: { code: "parse_pending", message: "the parser is a later ticket" } };
    },
    store(db, record) {
      upsertInboxRow(db, {
        accession: record.candidate.external_id,
        cik: record.candidate.cik ?? null,
        subject: record.candidate.subject ?? null,
        formType: record.candidate.form ?? "P",
        filedAt: record.candidate.accepted_at ?? null,
        fetchedAt: record.fetchedAt,
        sourceUrl: record.sourceUrl,
        sourceId: record.source.id,
        provenanceFloor: record.source.provenance_floor
      }, "rejected", { rejectReason: "parse_pending" });
      return { state: "rejected", rejection: { code: "parse_pending", message: "later" }, row_keys: [] };
    },
    documentUrl(candidate) { return `https://example.test/${candidate.external_id}.pdf`; },
    actorKey(actor) { return `actor:${actor.id}`; }
  };
}

const candidate = (over = {}) => ({
  source_id: "house-test",
  external_id: ACCESSION,
  subject: "2026",
  form: "P",
  accepted_at: "2026-12-10T00:00:00.000Z",
  ...over
});

test("one accession can exist once per source, and a lookup is source-scoped", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    for (const sourceId of ["source-a", "source-b"]) {
      upsertInboxRow(db, {
        accession: ACCESSION, cik: null, subject: "2026", formType: "P", fetchedAt: AT, sourceId
      }, "rejected");
    }
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 2);
    assert.equal(inboxState(db, ACCESSION, "source-a"), "rejected");
    assert.equal(inboxState(db, ACCESSION, "source-b"), "rejected");

    upsertInboxRow(db, {
      accession: ACCESSION, cik: null, subject: "2026", formType: "P", fetchedAt: AT, sourceId: "source-a"
    }, "parsed");
    assert.equal(inboxState(db, ACCESSION, "source-a"), "parsed");
    assert.equal(inboxState(db, ACCESSION, "source-b"), "rejected", "the other source keeps its own row");
  } finally {
    db.close();
  }
});

test("a source-scoped supersession and deletion leave the other source's row alone", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    for (const sourceId of ["source-a", "source-b"]) {
      upsertInboxRow(db, {
        accession: ACCESSION, cik: null, subject: "2026", formType: "P", fetchedAt: AT, sourceId
      }, "parsed");
    }
    markAccessionDeleted(db, { accession: ACCESSION, note: "gone", at: AT, sourceId: "source-a" });
    assert.equal(inboxState(db, ACCESSION, "source-a"), "deleted");
    assert.equal(inboxState(db, ACCESSION, "source-b"), "parsed");
    assert.equal(inboxRow(db, ACCESSION, "source-b").deleted_at, null);

    setInboxSupersededBy(db, ACCESSION, "20039999", "source-b");
    assert.equal(inboxState(db, ACCESSION, "source-b"), "superseded");
    assert.equal(inboxState(db, ACCESSION, "source-a"), "deleted");
    restoreAccession(db, ACCESSION, "source-b");
    assert.equal(inboxState(db, ACCESSION, "source-b"), "parsed");
  } finally {
    db.close();
  }
});

test("a source without a CIK stores and retries on its own subject", async () => {
  const source = registerSource(makeSource("house-test"));
  const db = openDb(":memory:", { mode: "live" });
  try {
    const runId = startIngestRun(db, { at: AT, trigger: "manual" });
    const stored = await intakeCandidate({ db, source, at: AT, rawDir: null, runId }, candidate());
    assert.equal(stored.outcome, "rejected");

    const inbox = inboxRow(db, ACCESSION, "house-test");
    assert.equal(inbox.cik, null);
    assert.equal(inbox.subject, "2026");

    advanceSourceCursor(db, "house-test", "2026", { externalId: ACCESSION, accepted_at: "2026-12-10T00:00:00.000Z", at: AT });
    assert.equal(sourceCursor(db, "house-test", "2026").last_accession, ACCESSION);

    const reopened = retryRejectedFiling(db, ACCESSION, { at: AT, note: "retry" });
    assert.equal(reopened.subject, "2026");
    assert.equal(inboxRow(db, ACCESSION, "house-test").state, "fetched");
    assert.equal(sourceCursor(db, "house-test", "2026"), null, "the source subject cursor is rewound");
  } finally {
    db.close();
  }
});

test("a retry of a CIK-less source refetches through intake and restores its subject cursor", async () => {
  const source = registerSource(makeSource("house-retry"));
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertInboxRow(db, {
      accession: ACCESSION, cik: null, subject: "2026", formType: "P",
      filedAt: "2026-12-10", fetchedAt: AT, sourceId: "house-retry"
    }, "rejected", { rejectReason: "parse_pending" });

    const result = await retryFiling(db, ACCESSION, { transport: {}, at: AT, rawDir: null });
    assert.equal(result.outcome, "rejected");
    assert.equal(result.reopened.subject, "2026");
    assert.equal(sourceCursor(db, "house-retry", "2026").last_accession, ACCESSION);
  } finally {
    db.close();
  }
});

test("a 404 on a CIK-less retry is a deletion on its source", async () => {
  registerSource(makeSource("house-gone", { fetchError: withStatus(404) }));
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertInboxRow(db, {
      accession: ACCESSION, cik: null, subject: "2026", formType: "P",
      filedAt: "2026-12-10", fetchedAt: AT, sourceId: "house-gone"
    }, "rejected", { rejectReason: "parse_pending" });

    const result = await retryFiling(db, ACCESSION, { transport: {}, at: AT, rawDir: null });
    assert.equal(result.outcome, "deleted");
    const inbox = inboxRow(db, ACCESSION, "house-gone");
    assert.equal(inbox.state, "deleted");
    assert.equal(inbox.cik, null);
  } finally {
    db.close();
  }
});

