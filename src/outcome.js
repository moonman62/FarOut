// The one outcome → report classification. Nightly, backfill and retry act on the typed outcome;
// only this table says how an outcome counts and whether the caller advances its cursor. The
// string switch lives here instead of drifting in each job.
//
// `kind` is the caller-facing class. `advance` means the cursor/page may move because the document
// reached a terminal state (stored, unreadable, rejected or deleted); a throttle and an error leave
// the caller where it was.

export const OUTCOME_CLASSES = Object.freeze({
  parsed: Object.freeze({ kind: "stored", fetched: 1, rows: true, advance: true }),
  needs_ocr: Object.freeze({ kind: "needs_ocr", fetched: 1, needsOcr: 1, advance: true }),
  rejected: Object.freeze({ kind: "rejected", fetched: 1, rejects: 1, advance: true }),
  deleted: Object.freeze({ kind: "deleted", deletions: 1, advance: true }),
  skipped: Object.freeze({ kind: "skipped", advance: true }),
  dry: Object.freeze({ kind: "dry" }),
  throttled: Object.freeze({ kind: "throttled" }),
  error: Object.freeze({ kind: "error" })
});

/** The classification for one typed outcome. An unknown outcome is a seam bug. */
export function classifyOutcome(result) {
  const entry = OUTCOME_CLASSES[result?.outcome];
  if (!entry) throw new Error(`Unknown intake outcome "${result?.outcome}".`);
  return entry;
}

/**
 * Count one outcome on a job report in one place. Returns the classification so the caller can
 * react to `kind` (stop, break the subject, continue).
 */
export function countOutcome(report, result) {
  const entry = classifyOutcome(result);
  if (entry.fetched) report.filings_fetched = (report.filings_fetched ?? 0) + 1;
  if (entry.rows) report.signals_stored = (report.signals_stored ?? 0) + (result.row_keys?.length ?? 0);
  if (entry.rejects) report.rejects = (report.rejects ?? 0) + 1;
  if (entry.needsOcr) report.needs_ocr = (report.needs_ocr ?? 0) + 1;
  if (entry.deletions) report.deletions = (report.deletions ?? 0) + 1;
  return entry;
}
