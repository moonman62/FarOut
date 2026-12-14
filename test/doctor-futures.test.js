// The doctor's futures checks: a contract with no first notice day, and a non-ISO one, both fail;
// a healthy desk passes and warns only about soft gaps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";

const DOCTOR = fileURLToPath(new URL("../scripts/doctor.js", import.meta.url));

function runDoctor(dbPath) {
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", DOCTOR], {
    env: { ...process.env, FAROUT_DB: dbPath, FAROUT_MODE: "live" },
    encoding: "utf8"
  });
  return { code: result.status, out: `${result.stdout}\n${result.stderr}` };
}

function withDb(prepare) {
  const dir = mkdtempSync(join(tmpdir(), "farout-doctor-"));
  const path = join(dir, "live.db");
  const db = openDb(path, { mode: "live" });
  try {
    seed(db, { now: new Date("2026-12-10T00:00:00Z") });
    prepare(db);
  } finally {
    db.close();
  }
  const result = runDoctor(path);
  rmSync(dir, { recursive: true, force: true });
  return result;
}

test("a contract with no first notice day fails the doctor", () => {
  const result = withDb((db) => db.prepare("UPDATE issuers SET contract_first_notice_day = NULL WHERE ticker = 'GCF27'").run());
  assert.match(result.out, /1 contracts have no first notice day/);
});

test("the doctor counts the OCR backlog", () => {
  const result = withDb((db) => db.prepare(`INSERT INTO filings_inbox(source_id, accession, form_type, fetched_at, state)
    VALUES('house-ptr','9116257','PTR','2026-12-10T00:00:00.000Z','needs_ocr')`).run());
  assert.match(result.out, /scans waiting for OCR 1/);
});

test("a non-ISO first notice day fails, and a healthy desk reports the paper-interest gap", () => {
  const broken = withDb((db) => db.prepare("UPDATE issuers SET contract_first_notice_day = 'soon' WHERE ticker = 'HGF27'").run());
  assert.match(broken.out, /non-ISO first notice day/);

  const healthy = withDb(() => {});
  assert.match(healthy.out, /root\(s\) without paper interest/);
});
