import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";

test("an older database gains the amendment and withdrawal columns on open", () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-db-"));
  const path = join(dir, "old.db");
  try {
    const first = openDb(path, { mode: "live" });
    first.exec("DROP INDEX IF EXISTS idx_signals_calibration");
    first.exec("ALTER TABLE signals DROP COLUMN withdrawn_at");
    first.exec("ALTER TABLE signals DROP COLUMN calibration");
    first.exec("ALTER TABLE signals DROP COLUMN calibration_run");
    first.exec("ALTER TABLE signals DROP COLUMN actor_role");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN period_of_report");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN original_submission_date");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN deleted_at");
    first.close();

    const db = openDb(path, { mode: "live" });
    try {
      const signalColumns = new Set(db.prepare("PRAGMA table_info(signals)").all().map((row) => row.name));
      const inboxColumns = new Set(db.prepare("PRAGMA table_info(filings_inbox)").all().map((row) => row.name));
      assert.ok(signalColumns.has("withdrawn_at"));
      for (const column of ["calibration", "calibration_run", "actor_role"]) {
        assert.ok(signalColumns.has(column), `${column} is added back`);
      }
      for (const column of ["period_of_report", "original_submission_date", "deleted_at"]) {
        assert.ok(inboxColumns.has(column), `${column} is added back`);
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
