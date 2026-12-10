import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { inboxRow, retryRejectedFiling } from "../src/repo.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const CONTACT = fileURLToPath(new URL("./fixtures/contact.txt", import.meta.url));
const ACCESSION = "0001628280-26-071170";
const CIK = "0000278166";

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
    const row = retryRejectedFiling(db, ACCESSION, { at: "2026-12-10T12:00:00.000Z", note: "retry" });
    assert.equal(row.cik, CIK);
    assert.equal(inboxRow(db, ACCESSION).state, "fetched");
    assert.equal(inboxRow(db, ACCESSION).reject_reason, null);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors WHERE cik = ?").get(CIK).n, 0);

    assert.equal(retryRejectedFiling(db, ACCESSION, { at: "2026-12-10T12:00:00.000Z", note: "again" }), null, "already fetched");
    db.prepare("UPDATE filings_inbox SET state = 'parsed' WHERE accession = ?").run(ACCESSION);
    assert.equal(retryRejectedFiling(db, ACCESSION, { at: "2026-12-10T12:00:00.000Z", note: "x" }), null);
  } finally {
    db.close();
  }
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
    assert.equal(inboxRow(after, ACCESSION).state, "fetched");
    after.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(`${file}${suffix}`)) rmSync(`${file}${suffix}`); } catch { /* locks */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
