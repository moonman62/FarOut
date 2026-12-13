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
    first.exec("DROP INDEX IF EXISTS idx_signals_source_external");
    first.exec("ALTER TABLE signals DROP COLUMN withdrawn_at");
    first.exec("ALTER TABLE signals DROP COLUMN calibration");
    first.exec("ALTER TABLE signals DROP COLUMN calibration_run");
    first.exec("ALTER TABLE signals DROP COLUMN actor_role");
    for (const column of ["source_id", "provenance_floor", "reliability_discount", "eligibility_rule", "expected_move", "lag_kind"]) {
      first.exec(`ALTER TABLE signals DROP COLUMN ${column}`);
    }
    // Ticket 06: the descriptor's scoring shape and the notification date.
    for (const column of ["strength_model", "band_cap", "band_unknown", "band_tiers_json", "relationship_discount", "half_life_days", "notification_date", "days_to_cover_state"]) {
      first.exec(`ALTER TABLE signals DROP COLUMN ${column}`);
    }
    first.exec("ALTER TABLE filings_inbox DROP COLUMN period_of_report");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN raw_sha256");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN original_submission_date");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN deleted_at");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN provenance_floor");
    first.exec("ALTER TABLE filings_inbox DROP COLUMN subject");
    // The old inbox CHECK refused `needs_ocr`, keyed on accession alone and demanded a CIK;
    // rebuild it the way an older build left it. (`source_id` is left for the rebuild to drop.)
    first.exec("ALTER TABLE filings_inbox RENAME TO filings_inbox_old");
    first.exec(`CREATE TABLE filings_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, accession TEXT NOT NULL UNIQUE, cik TEXT NOT NULL,
      ticker TEXT, form_type TEXT NOT NULL, filed_at TEXT, fetched_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'fetched' CHECK (state IN ('fetched','parsed','rejected','superseded','deleted')))`);
    first.exec("INSERT INTO filings_inbox(id, accession, cik, ticker, form_type, filed_at, fetched_at, state) SELECT id, accession, cik, ticker, form_type, filed_at, fetched_at, state FROM filings_inbox_old");
    first.exec("DROP TABLE filings_inbox_old");
    // Old cursor and progress tables were keyed by the subject alone.
    first.exec("ALTER TABLE ingest_cursors RENAME TO ingest_cursors_old");
    first.exec("CREATE TABLE ingest_cursors (cik TEXT PRIMARY KEY, last_accession TEXT, last_acceptance_at TEXT, updated_at TEXT NOT NULL, tolerated_deletion_at TEXT)");
    first.exec("INSERT INTO ingest_cursors(cik, last_accession, last_acceptance_at, updated_at, tolerated_deletion_at) SELECT cik, last_accession, last_acceptance_at, updated_at, tolerated_deletion_at FROM ingest_cursors_old");
    first.exec("DROP TABLE ingest_cursors_old");
    first.exec("ALTER TABLE backfill_progress RENAME TO backfill_progress_old");
    first.exec(`CREATE TABLE backfill_progress (cik TEXT PRIMARY KEY, pages_done INTEGER NOT NULL DEFAULT 0, filings_seen INTEGER NOT NULL DEFAULT 0, filings_fetched INTEGER NOT NULL DEFAULT 0, signals_stored INTEGER NOT NULL DEFAULT 0, rejects INTEGER NOT NULL DEFAULT 0, deletions INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT)`);
    first.exec("INSERT INTO backfill_progress(cik, pages_done, started_at, updated_at) VALUES('0000000001', 2, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')");
    first.exec("DROP TABLE backfill_progress_old");
    first.exec("DROP INDEX idx_alerts_ticker_day");
    first.exec("ALTER TABLE alerts DROP COLUMN day");
    first.exec("ALTER TABLE alerts DROP COLUMN count");
    first.exec("ALTER TABLE alerts DROP COLUMN source_url");
    first.exec("ALTER TABLE alerts DROP COLUMN amends_accession");
    // Ticket 05: unresolved actors, member committees and the inbox identity queue.
    first.exec("DROP INDEX IF EXISTS idx_actors_identity_status");
    first.exec("DROP TABLE IF EXISTS identity_aliases");
    first.exec("DROP TABLE IF EXISTS identity_queue");
    first.exec("DROP TABLE IF EXISTS member_committees");
    first.exec("DROP TABLE IF EXISTS committees");
    for (const column of ["status", "chamber", "state", "district", "bioguide_id", "queue_reason", "resolved_at"]) {
      first.exec(`ALTER TABLE actors DROP COLUMN ${column}`);
    }
    first.exec("ALTER TABLE members DROP COLUMN committees");
    // Ticket 10: the float-proxy fetch date.
    first.exec("ALTER TABLE issuers DROP COLUMN float_fetched_at");
    first.close();

    const db = openDb(path, { mode: "live" });
    try {
      const signalColumns = new Set(db.prepare("PRAGMA table_info(signals)").all().map((row) => row.name));
      const inboxColumns = new Set(db.prepare("PRAGMA table_info(filings_inbox)").all().map((row) => row.name));
      const alertColumns = new Set(db.prepare("PRAGMA table_info(alerts)").all().map((row) => row.name));
      const actorColumns = new Set(db.prepare("PRAGMA table_info(actors)").all().map((row) => row.name));
      const memberColumns = new Set(db.prepare("PRAGMA table_info(members)").all().map((row) => row.name));
      const issuerColumns = new Set(db.prepare("PRAGMA table_info(issuers)").all().map((row) => row.name));
      assert.ok(signalColumns.has("withdrawn_at"));
      for (const column of ["calibration", "calibration_run", "actor_role"]) {
        assert.ok(signalColumns.has(column), `${column} is added back`);
      }
      for (const column of [
        "source_id", "provenance_floor", "reliability_discount", "eligibility_rule", "expected_move", "lag_kind",
        "strength_model", "band_cap", "band_unknown", "band_tiers_json", "relationship_discount", "half_life_days",
        "notification_date", "days_to_cover_state"
      ]) {
        assert.ok(signalColumns.has(column), `${column} is added back`);
      }
      for (const column of ["period_of_report", "raw_sha256", "original_submission_date", "deleted_at", "source_id", "provenance_floor"]) {
        assert.ok(inboxColumns.has(column), `${column} is added back`);
      }
      for (const column of ["day", "count", "source_url", "amends_accession"]) {
        assert.ok(alertColumns.has(column), `${column} is added back`);
      }
      for (const column of ["status", "chamber", "state", "district", "bioguide_id", "queue_reason", "resolved_at"]) {
        assert.ok(actorColumns.has(column), `${column} is added back`);
      }
      assert.ok(memberColumns.has("committees"), "committees are added back");
      assert.ok(issuerColumns.has("float_fetched_at"), "the float-proxy date is added back");
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'identity_queue'").get());
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'identity_aliases'").get());
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'member_committees'").get());
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'committees'").get());
      const queueIndexes = db.prepare("PRAGMA index_list(identity_queue)").all().map((row) => row.name);
      assert.ok(queueIndexes.includes("idx_identity_queue_state"));
      const indexes = db.prepare("PRAGMA index_list(alerts)").all().map((row) => row.name);
      assert.ok(indexes.includes("idx_alerts_ticker_day"));

      // The unreadable-document state now passes the rebuilt inbox CHECK.
      db.prepare(`INSERT INTO filings_inbox(accession, cik, form_type, fetched_at, state)
        VALUES('OCR-1', '0000000001', 'PTR', '2026-12-01T00:00:00Z', 'needs_ocr')`).run();

      // A legacy actor picks up the resolved status default; an unresolved one queues visibly.
      db.prepare(`INSERT INTO actors(id, name, kind, role, alpha, hit_rate, sample_size, bio)
        VALUES('legacy','Legacy','insider','CEO',0.5,0.5,0,'')`).run();
      assert.equal(db.prepare("SELECT status FROM actors WHERE id = 'legacy'").get().status, "resolved");
      db.prepare(`INSERT INTO actors(id, name, kind, role, alpha, hit_rate, sample_size, bio, status, queue_reason)
        VALUES('unresolved:x','X','politician','Unresolved',0.5,0.5,0,'','unresolved','unmatched')`).run();
      assert.equal(db.prepare("SELECT status FROM actors WHERE id = 'unresolved:x'").get().status, "unresolved");

      const cursorKey = db.prepare("PRAGMA table_info(ingest_cursors)").all()
        .filter((row) => row.pk > 0).map((row) => row.name).sort();
      assert.deepEqual(cursorKey, ["cik", "source_id"], "cursors are keyed per source");
      const progressKey = db.prepare("PRAGMA table_info(backfill_progress)").all()
        .filter((row) => row.pk > 0).map((row) => row.name).sort();
      assert.deepEqual(progressKey, ["cik", "source_id"], "progress is keyed per source");
      assert.equal(db.prepare("SELECT source_id, pages_done FROM backfill_progress").get().source_id, "sec-form4");
      assert.equal(db.prepare("SELECT source_id FROM ingest_cursors LIMIT 1").get()?.source_id ?? "sec-form4", "sec-form4");
    } finally {
      db.close();
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows may hold the WAL briefly */ }
  }
});
