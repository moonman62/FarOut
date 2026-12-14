// The futures write seam, directly: reject holds the cursor, a fact becomes a row without a copy branch,
// and an empty publication records the day.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import {
  rejectFuturesDocument, writeEmptyFuturesDocument, writeFuturesDocument, writeFuturesNote
} from "../src/futures-write.js";
import { upsertContractStub } from "../src/repo.js";

const source = {
  id: "comex-notices", provenance_floor: 0.95, lens: "futures", ratio_tiers: [1, 1.5, 2, 3, 4],
  half_life: 6, expected_move: 0.09, eligibility_rule: "always", reliability_discount: 0.1,
  strength_model: "ratio_tiers", lag_kind: "snapshot", relationship_discount: 1
};
const record = (day = "2026-12-11") => ({
  candidate: { external_id: day, subject: "publication", form: "COMEX-NOTICES", accepted_at: `${day}T22:00:00.000Z` },
  source, parsed: { ok: true, document: {} }, fetchedAt: `${day}T23:00:00.000Z`,
  rawPath: null, rawSha256: null, sourceUrl: "https://example.test/report"
});

test("a rejection writes the inbox row and throws so the cursor holds", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const rejected = { ...record(), parsed: { ok: false, rejection: { code: "malformed_pdf", message: "boom" } } };
    assert.throws(() => rejectFuturesDocument(db, rejected, { day: "2026-12-11" }), /rejected \(malformed_pdf\)/);
    const row = db.prepare("SELECT state, reject_reason FROM filings_inbox").get();
    assert.equal(row.state, "rejected");
    assert.match(row.reject_reason, /malformed_pdf: boom/);
  } finally {
    db.close();
  }
});

test("a fact becomes a row with the kind's own label as its title", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold", root: "GC", month: "Z26", firstNoticeDay: "2026-11-30" });
    const out = writeFuturesDocument(db, record(), {
      day: "2026-12-11", contract: "GCZ26", observedAt: "2026-12-11T22:00:00.000Z", publication: "2026-12-11",
      sourceKind: "comex_notice",
      facts: [{ kind: "notice_unstopped", ratio: 2, detail: "8 of 10 unmatched" }],
      note: "one signal"
    });
    const row = db.prepare("SELECT title, detail, anticipatory FROM signals").get();
    assert.equal(row.title, "Unowned delivery notices", "the kind label is the default copy");
    assert.equal(row.detail, "8 of 10 unmatched");
    assert.equal(row.anticipatory, 1);
    assert.equal(out.alert_days.length, 1);
    assert.match(db.prepare("SELECT note FROM filings_inbox").get().note, /one signal/);
  } finally {
    db.close();
  }
});

test("a root read with no contract still records the day", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const out = writeFuturesDocument(db, record(), {
      day: "2026-12-11", contract: null, observedAt: "2026-12-11T22:00:00.000Z", publication: "2026-12-11",
      sourceKind: "comex_registrar",
      facts: [{ kind: "registered_cover_low", ratio: 2, detail: "thin" }], note: "no live contract"
    });
    assert.equal(out.row_keys.length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.match(db.prepare("SELECT note FROM filings_inbox").get().note, /no live contract/);
  } finally {
    db.close();
  }
});

test("an empty publication and a bare note both record a parsed row", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    writeEmptyFuturesDocument(db, record("2026-12-10"), { day: "2026-12-10", note: "no notices published" });
    writeFuturesNote(db, record("2026-12-11"), { day: "2026-12-11", note: "counts only" });
    const rows = db.prepare("SELECT state, note FROM filings_inbox ORDER BY accession").all();
    assert.deepEqual(rows.map((row) => row.state), ["parsed", "parsed"]);
    assert.equal(rows[1].note, "counts only");
  } finally {
    db.close();
  }
});
