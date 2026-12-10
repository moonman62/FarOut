// Raw-XML retention. Raw filings age out after the retention window; the signal row, its
// accession and its SEC URL are evidence of record and stay forever. A document still cited by an
// open cohort or an open paper pick is never removed, however old it is.

import { existsSync, unlinkSync } from "node:fs";
import { RAW_DIR, RAW_RETENTION_DAYS } from "./config.js";

const DAY_MS = 86_400_000;

/**
 * Delete stored raw XML older than the retention window, keeping every document an open ledger
 * row still cites. Rows are marked `raw_pruned_at`; their `raw_path` stays for history.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{now?:Date, rawDir?:string, retentionDays?:number, dryRun?:boolean}} options
 * @returns {{pruned:number, kept:number, missing:number, retention_days:number}}
 */
export function pruneRawXml(db, {
  now = new Date(),
  rawDir = RAW_DIR,
  retentionDays = RAW_RETENTION_DAYS,
  dryRun = false
} = {}) {
  if (!rawDir) return { pruned: 0, kept: 0, missing: 0, retention_days: retentionDays };

  const at = now.toISOString();
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS).toISOString();
  const candidates = db.prepare(`
    SELECT s.raw_path AS path
    FROM signals s
    WHERE s.raw_path IS NOT NULL AND s.raw_pruned_at IS NULL
    GROUP BY s.raw_path
    HAVING MAX(s.observed_at) < ?
      AND SUM((SELECT COUNT(*) FROM cohorts c WHERE c.signal_id = s.id AND c.state = 'open')) = 0
      AND SUM((SELECT COUNT(*) FROM paper_positions p WHERE p.signal_id = s.id AND p.state = 'open')) = 0
    ORDER BY s.raw_path`).all(cutoff).map((row) => row.path);

  // A rejected or unparsed filing has raw XML too, but no signal to cite it. It ages out on its
  // fetch time and never keeps a shared file alive through a signal path.
  const inboxOnly = db.prepare(`
    SELECT DISTINCT i.raw_path AS path FROM filings_inbox i
    WHERE i.raw_path IS NOT NULL AND i.raw_pruned_at IS NULL AND i.fetched_at < ?
      AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.raw_path = i.raw_path)
    ORDER BY i.raw_path`).all(cutoff).map((row) => row.path);

  const markSignal = db.prepare("UPDATE signals SET raw_pruned_at = ? WHERE raw_path = ? AND raw_pruned_at IS NULL");
  const markInbox = db.prepare("UPDATE filings_inbox SET raw_pruned_at = ? WHERE raw_path = ? AND raw_pruned_at IS NULL");
  const total = db.prepare(`
    SELECT COUNT(DISTINCT raw_path) AS n FROM signals
    WHERE raw_path IS NOT NULL AND raw_pruned_at IS NULL`).get().n;
  let pruned = 0;
  let missing = 0;

  for (const path of new Set([...candidates, ...inboxOnly])) {
    if (!dryRun) {
      try {
        if (existsSync(path)) unlinkSync(path);
        else missing++;
      } catch (err) {
        if (err.code === "ENOENT") missing++;
        else continue; // a locked file is retried on the next pass
      }
      markSignal.run(at, path);
      markInbox.run(at, path);
    }
    pruned++;
  }

  return { pruned, kept: Math.max(0, total - candidates.length), missing, retention_days: retentionDays };
}
