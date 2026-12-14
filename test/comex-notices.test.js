// The notice source: a bounded catch-up window, one row per contract and day, an empty publication
// stored as skipped, and a mismatched date that holds the cursor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { extractPdfText } from "../src/document-text.js";
import { discover, parse, store, descriptor } from "../src/sources/comex-notices.js";
import { contractStub, deliveryNotice, inboxState } from "../src/repo.js";
import { validateSource } from "../src/sources/contract.js";
import { comexNoticeSource } from "../src/sources/comex-notices.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/comex/MetalsIssuesAndStopsReport.pdf", import.meta.url));
const DAY = "2026-12-11";

const record = (db, parsed, overrides = {}) => ({
  candidate: { external_id: DAY, subject: "publication", form: "COMEX-NOTICES", accepted_at: `${DAY}T22:00:00.000Z`, ...overrides },
  source: { id: descriptor.id, provenance_floor: descriptor.provenance_floor },
  parsed,
  fetchedAt: `${DAY}T23:00:00.000Z`,
  rawPath: null,
  rawSha256: null,
  sourceUrl: "https://www.cmegroup.com/delivery_reports/MetalsIssuesAndStopsReport.pdf",
  ...overrides
});

test("the source registers with the futures descriptor", () => {
  const validated = validateSource(comexNoticeSource);
  assert.equal(validated.descriptor.lens, "futures");
  assert.deepEqual([...validated.descriptor.kinds], ["notice_unstopped", "notice_queue_build"]);
  assert.equal(validated.document.extension, "pdf");
});

test("a fresh cursor takes the last three trading days and never the current one", async () => {
  const plan = await discover({ mode: "nightly", cursorFor: () => null, now: new Date("2026-12-13T12:00:00Z") });
  const days = plan.subjects.map((subject) => subject.groups[0].candidates[0].external_id);
  assert.deepEqual(days, ["2026-12-09", "2026-12-10", "2026-12-11"]);
});

test("the window starts after the cursor and is capped at ten days", async () => {
  const after = await discover({ mode: "nightly", cursorFor: () => ({ last_accession: "2026-12-10" }), now: new Date("2026-12-13T12:00:00Z") });
  assert.deepEqual(after.subjects.map((s) => s.groups[0].candidates[0].external_id), ["2026-12-11"]);

  const long = await discover({ mode: "nightly", cursorFor: () => ({ last_accession: "2026-11-01" }), now: new Date("2026-12-13T12:00:00Z") });
  assert.equal(long.subjects.length, 10);
  assert.equal(long.subjects[0].groups[0].candidates[0].external_id, "2026-11-02");
});

test("the real report parses through the source seam", async () => {
  const result = await parse(readFileSync(FIXTURE), { external_id: DAY });
  assert.equal(result.ok, true);
  assert.equal(result.document.rows.length, 3);
});

test("an empty document is a typed rejection, not an empty parse", async () => {
  const result = await parse(Buffer.alloc(0), { external_id: DAY });
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "empty_document");
  const bad = await parse(Buffer.from("not a pdf"), { external_id: DAY });
  assert.equal(bad.rejection.code, "malformed_pdf");
});

test("the store writes one tape row per contract and names the archive route", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const parsed = { ok: true, document: {
      business_date: DAY,
      rows: [{ contract: "GCZ26", root: "GC", month: "Z26", notices: 8, stopped: 6 }],
      untracked: [{ contract: "DECEMBER 2026 PALLADIUM FUTURES NYMEX" }]
    } };
    store(db, record(db, parsed, { route: "archive", snapshot_date: "2026-12-12" }));
    assert.deepEqual(deliveryNotice(db, "GCZ26", DAY), { notices: 8, stopped: 6 });
    assert.equal(contractStub(db, "GCZ26").contract_root, "GC");
    const inbox = db.prepare("SELECT state, note FROM filings_inbox WHERE accession = ? AND source_id = ?").get(DAY, descriptor.id);
    assert.equal(inbox.state, "parsed");
    assert.match(inbox.note, /archive, snapshot 2026-12-12/);
    assert.match(inbox.note, /PALLADIUM/);
  } finally {
    db.close();
  }
});

test("a published day with no deliveries is skipped, and a rerun overwrites rather than duplicates", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    store(db, record(db, { ok: true, document: { empty: true, business_date: DAY } }));
    const empty = db.prepare("SELECT state, note FROM filings_inbox WHERE accession = ? AND source_id = ?").get(DAY, descriptor.id);
    assert.equal(empty.state, "parsed");
    assert.match(empty.note, /no notices published/);

    const parsed = { ok: true, document: { business_date: DAY, rows: [{ contract: "SIZ26", root: "SI", month: "Z26", notices: 10, stopped: 4 }], untracked: [] } };
    store(db, record(db, parsed));
    store(db, record(db, parsed));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM delivery_notice").get().n, 1);
    assert.equal(deliveryNotice(db, "SIZ26", DAY).notices, 10);
  } finally {
    db.close();
  }
});

test("a late report keeps its own date and notes the day that was asked for", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const parsed = { ok: true, document: { business_date: DAY, rows: [{ contract: "GCZ26", root: "GC", month: "Z26", notices: 1, stopped: 1 }], untracked: [] } };
    store(db, record(db, parsed, { external_id: "2026-12-10" }));
    assert.deepEqual(deliveryNotice(db, "GCZ26", DAY), { notices: 1, stopped: 1 }, "stored under the document date");
    assert.ok(inboxState(db, "2026-12-10", descriptor.id), "the accession stays the requested day");
    const note = db.prepare("SELECT note FROM filings_inbox WHERE accession = ? AND source_id = ?").get("2026-12-10", descriptor.id).note;
    assert.match(note, /requested 2026-12-10/);
  } finally {
    db.close();
  }
});

test("a rejected notice report stores its reason and holds the cursor", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const parsed = { ok: false, rejection: { code: "malformed_pdf", message: "boom" } };
    assert.throws(() => store(db, record(db, parsed)), /rejected/);
    const row = db.prepare("SELECT state, reject_reason FROM filings_inbox WHERE accession = ? AND source_id = ?").get(DAY, descriptor.id);
    assert.equal(row.state, "rejected");
    assert.match(row.reject_reason, /malformed_pdf: boom/);
  } finally {
    db.close();
  }
});
