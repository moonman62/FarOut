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
    first.exec("ALTER TABLE filings_inbox DROP COLUMN raw_sha256");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN original_submission_date");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN deleted_at");
    first.exec("DROP INDEX idx_alerts_ticker_day");
    first.exec("ALTER TABLE alerts DROP COLUMN day");
    first.exec("ALTER TABLE alerts DROP COLUMN count");
    first.exec("ALTER TABLE alerts DROP COLUMN source_url");
    first.exec("ALTER TABLE alerts DROP COLUMN amends_accession");
    first.close();

    const db = openDb(path, { mode: "live" });
    try {
      const signalColumns = new Set(db.prepare("PRAGMA table_info(signals)").all().map((row) => row.name));
      const inboxColumns = new Set(db.prepare("PRAGMA table_info(filings_inbox)").all().map((row) => row.name));
      const alertColumns = new Set(db.prepare("PRAGMA table_info(alerts)").all().map((row) => row.name));
      assert.ok(signalColumns.has("withdrawn_at"));
      for (const column of ["calibration", "calibration_run", "actor_role"]) {
        assert.ok(signalColumns.has(column), `${column} is added back`);
      }
      for (const column of ["period_of_report", "raw_sha256", "original_submission_date", "deleted_at"]) {
        assert.ok(inboxColumns.has(column), `${column} is added back`);
      }
      for (const column of ["day", "count", "source_url", "amends_accession"]) {
        assert.ok(alertColumns.has(column), `${column} is added back`);
      }
      const indexes = db.prepare("PRAGMA index_list(alerts)").all().map((row) => row.name);
      assert.ok(indexes.includes("idx_alerts_ticker_day"));
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
