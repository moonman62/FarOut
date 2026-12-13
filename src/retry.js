// Re-open one rejected filing and refetch it through the intake seam.
//
// The retry is the third caller of `intakeAccession`: it reopens the inbox row, rewinds nothing
// itself beyond `retryRejectedFiling`, and lets intake own the fetch, the raw document and the
// store. The source and the cursor subject come from the row, so a source without a CIK retries
// like any other. On a stored or deleted outcome the cursor is put back to the accession; on a
// transport failure the cursor stays rewound so the next nightly picks the accession up.

import { transaction } from "./db.js";
import { intakeAccession } from "./intake.js";
import { classifyOutcome } from "./outcome.js";
import { getSource } from "./sources/index.js";
import { advanceSourceCursor, inboxRow, retryRejectedFiling } from "./repo.js";

export const RETRY_OUTCOMES = Object.freeze([
  "parsed", "needs_ocr", "rejected", "deleted", "error", "throttled", "skipped"
]);

/**
 * The operator line for one retry outcome. Only `error` and `throttled` carry an `error` object;
 * `needs_ocr` and `skipped` do not, so the command must never dereference it unconditionally.
 */
export function retryReport(result) {
  switch (result?.outcome) {
    case "parsed":
      return { level: "log", message: `Reopened and stored ${result.accession}: ${result.row_keys?.length ?? 0} row(s) now in the index.` };
    case "rejected":
      return { level: "log", message: `Reopened ${result.accession}; it is still rejected: ${result.rejection?.message ?? "unknown reason"}.` };
    case "deleted":
      return { level: "log", message: `Reopened ${result.accession}; the document now answers ${result.status} and is recorded as deleted.` };
    case "needs_ocr":
      return { level: "warn", message: `Reopened ${result.accession}; it still has no text layer and needs OCR.` };
    case "throttled":
      return { level: "warn", message: `Reopened ${result.accession}; the source throttled the refetch: ${result.error?.message ?? "no message"}.` };
    default:
      return {
        level: "warn",
        message: `Reopened ${result?.accession}; the refetch failed: ${result?.error?.message ?? result?.outcome ?? "unknown outcome"}.`
      };
  }
}

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} accession
 * @param {{transport?: object, transports?: Record<string, object>, at?: string,
 *          rawDir?: string|null, runId?: number|null, sourceId?: string|null, log?: Function}} options
 * @returns {Promise<{reopened:object|null, outcome:string, accession:string, row_keys?:string[],
 *           rejection?:object|null, error?:Error}>}
 */
export async function retryFiling(db, accession, {
  transport = null, transports = {}, at = new Date().toISOString(), rawDir, runId = null,
  sourceId = null, log = () => {}
} = {}) {
  // The inbox row names its source; every re-open and restore below is scoped by it so two sources
  // that happen to share an accession never move each other's row.
  const known = inboxRow(db, accession, sourceId);
  const sourceIdOfRow = sourceId ?? known?.source_id ?? "sec-form4";
  const row = retryRejectedFiling(db, accession, {
    at,
    sourceId: sourceIdOfRow,
    note: `Reopened for retry at ${at} after an operator fix.`
  });
  if (!row) return { reopened: null, outcome: "skipped", accession };
  const subject = row.subject ?? row.cik;
  log(`Reopened ${accession} (${row.ticker ?? subject}); the cursor for ${subject} was rewound.`);

  const source = getSource(sourceIdOfRow);
  if (!source) return { reopened: null, outcome: "error", accession, error: new Error(`Unknown source "${sourceIdOfRow}".`) };
  const context = {
    db,
    source,
    transport: transports[sourceIdOfRow] ?? transport,
    issuer: row.cik ? { cik: row.cik, ticker: row.ticker } : null,
    at,
    rawDir,
    runId,
    refetchKnown: true
  };
  // The source adapts its own row shape; the generic candidate is CIK-free and subject-keyed.
  const candidate = source.candidateFrom
    ? source.candidateFrom(context, { accession: row.accession, form: row.form_type, accepted_at: row.filed_at })
    : {
      source_id: sourceIdOfRow,
      external_id: row.accession,
      subject: subject ?? null,
      form: row.form_type,
      accepted_at: row.filed_at
    };
  const result = await intakeAccession(context, candidate);

  if (classifyOutcome(result).advance && subject) {
    // The inbox stores a filing date; the cursor compares instants, so stamp the day's start.
    const accepted_at = row.filed_at ? `${String(row.filed_at).slice(0, 10)}T00:00:00.000Z` : at;
    transaction(db, () => advanceSourceCursor(db, sourceIdOfRow, subject, {
      externalId: row.accession, accepted_at, at
    }));
  }
  return { ...result, reopened: row };
}



