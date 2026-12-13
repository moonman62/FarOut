import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { inboxRow, retryRejectedFiling } from "../src/repo.js";
import { retryFiling, retryReport } from "../src/retry.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const CONTACT = fileURLToPath(new URL("./fixtures/contact.txt", import.meta.url));
const ACCESSION = "0001628280-26-071170";
const CIK = "0000278166";
const XML = readFileSync(new URL("./fixtures/form4/sale-cvco.xml", import.meta.url), "utf8");
const AT = "2026-12-10T12:00:00.000Z";

const withStatus = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

function fakeTransport({ document = XML } = {}) {
  return {
    async fetchAccession() {
      if (document === "throws") throw withStatus(500);
      if (document === null) throw withStatus(404);
      return { xml: document, name: `${ACCESSION}.xml`, url: null };
    }
  };
}

function seeded(db) {
  db.prepare(`INSERT INTO ingest_cursors(cik, last_accession, last_acceptance_at, updated_at)
    VALUES(?,?,?,?)`).run(CIK, ACCESSION, "2026-12-09T22:00:00.000Z", "2026-12-09T22:00:00.000Z");
  db.prepare(`INSERT INTO filings_inbox(accession, cik, ticker, form_type, filed_at, fetched_at, state, reject_reason)
    VALUES(?,?,?,?,?,?,?,?)`).run(ACCESSION, CIK, "CVCO", "4", "2026-12-09", "2026-12-09T22:01:00.000Z", "rejected", "malformed_xml");
}

test("a rejected row reopens and its cursor is rewound; a parsed row is untouched", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    seeded(db);
    const row = retryRejectedFiling(db, ACCESSION, { at: AT, note: "retry" });
    assert.equal(row.cik, CIK);
    assert.equal(inboxRow(db, ACCESSION).state, "fetched");
    assert.equal(inboxRow(db, ACCESSION).reject_reason, null);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors WHERE cik = ?").get(CIK).n, 0);

    assert.equal(retryRejectedFiling(db, ACCESSION, { at: AT, note: "again" }), null, "already fetched");
    db.prepare("UPDATE filings_inbox SET state = 'parsed' WHERE accession = ?").run(ACCESSION);
    assert.equal(retryRejectedFiling(db, ACCESSION, { at: AT, note: "x" }), null);
  } finally {
    db.close();
  }
});

test("retry refetches through intake, stores the document and restores the cursor", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    seeded(db);
    const result = await retryFiling(db, ACCESSION, { transport: fakeTransport(), at: AT, rawDir: null });
    assert.equal(result.outcome, "parsed");
    assert.equal(db.prepare("SELECT state FROM filings_inbox WHERE accession = ?").get(ACCESSION).state, "parsed");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1);
    const cursor = db.prepare("SELECT * FROM ingest_cursors WHERE cik = ?").get(CIK);
    assert.equal(cursor.last_accession, ACCESSION);
  } finally {
    db.close();
  }
});

test("a failed refetch keeps the row reopened and the cursor rewound; a 404 is a deletion", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    seeded(db);
    const failed = await retryFiling(db, ACCESSION, { transport: fakeTransport({ document: "throws" }), at: AT, rawDir: null });
    assert.equal(failed.outcome, "error");
    assert.equal(db.prepare("SELECT state FROM filings_inbox WHERE accession = ?").get(ACCESSION).state, "fetched");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors WHERE cik = ?").get(CIK).n, 0, "the next ingest retries");

    db.prepare("UPDATE filings_inbox SET state = 'rejected' WHERE accession = ?").run(ACCESSION);
    const deleted = await retryFiling(db, ACCESSION, { transport: fakeTransport({ document: null }), at: AT, rawDir: null });
    assert.equal(deleted.outcome, "deleted");
    assert.equal(db.prepare("SELECT state FROM filings_inbox WHERE accession = ?").get(ACCESSION).state, "deleted");
  } finally {
    db.close();
  }
});

test("a needs_ocr retry reports without an error object", () => {
  const report = retryReport({ outcome: "needs_ocr", accession: ACCESSION });
  assert.equal(report.level, "warn");
  assert.match(report.message, /needs OCR/);
});

test("an error retry without a message still reports its outcome", () => {
  const report = retryReport({ outcome: "error", accession: ACCESSION });
  assert.equal(report.level, "warn");
  assert.match(report.message, /error/);
});

test("the retry command reports an unknown accession and a real one", () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-retry-"));
  const file = join(dir, "live.db");
  const env = { ...process.env, FAROUT_MODE: "live", FAROUT_DB: file, FAROUT_CONTACT_FILE: CONTACT };
  const run = (...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/filings-retry.js", ...args], {
    cwd: root, env, encoding: "utf8"
  });
  try {
    const db = openDb(file, { mode: "live" });
    seeded(db);
    db.close();

    const missing = run("0000000000-00-000000");
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /No inbox row/);

    const ok = run(ACCESSION);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /Reopened/);
    const after = openDb(file, { mode: "live" });
    // Offline the row stays reopened for the next ingest; online it is refetched and parsed.
    assert.ok(["fetched", "parsed"].includes(inboxRow(after, ACCESSION).state));
    after.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(`${file}${suffix}`)) rmSync(`${file}${suffix}`); } catch { /* locks */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
