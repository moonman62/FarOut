// Re-open one rejected filing and refetch it through the intake seam.
//
// The retry is the third caller of `intakeAccession`: it reopens the inbox row, rewinds nothing
// itself beyond `retryRejectedFiling`, and lets intake own the fetch, the raw document and the
// store. On a stored or deleted outcome the cursor is put back to the accession; on a transport
// failure the cursor stays rewound so the next nightly picks the accession up.

import { transaction } from "./db.js";
import { intakeAccession } from "./intake.js";
import { advanceIngestCursor, retryRejectedFiling } from "./repo.js";

export const RETRY_OUTCOMES = Object.freeze([
  "parsed", "rejected", "deleted", "error", "throttled", "skipped"
]);

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} accession
 * @param {{transport: {fetchAccession:Function}, at?: string, rawDir?: string|null,
 *          runId?: number|null, log?: Function}} options
 * @returns {Promise<{reopened:object|null, outcome:string, accession:string, row_keys?:string[],
 *           rejection?:object|null, error?:Error}>}
 */
export async function retryFiling(db, accession, { transport, at = new Date().toISOString(), rawDir, runId = null, log = () => {} } = {}) {
  const row = retryRejectedFiling(db, accession, {
    at,
    note: `Reopened for retry at ${at} after an operator fix.`
  });
  if (!row) return { reopened: null, outcome: "skipped", accession };
  log(`Reopened ${accession} (${row.ticker ?? row.cik}); the cursor for ${row.cik} was rewound.`);

  const result = await intakeAccession({
    db,
    transport,
    issuer: { cik: row.cik, ticker: row.ticker },
    at,
    rawDir,
    runId,
    refetchKnown: true
  }, { accession: row.accession, form: row.form_type, acceptedAt: row.filed_at });

  if (["parsed", "rejected", "deleted"].includes(result.outcome)) {
    // The inbox stores a filing date; the cursor compares instants, so stamp the day's start.
    const acceptedAt = row.filed_at ? `${String(row.filed_at).slice(0, 10)}T00:00:00.000Z` : at;
    transaction(db, () => advanceIngestCursor(db, row.cik, {
      accession: row.accession, acceptedAt, at
    }));
  }
  return { ...result, reopened: row };
}
