// The one intake seam. Every discovery job fetches one accession through `intakeAccession`, so the
// fetch, raw naming and content hash, the store-or-tolerated-deletion decision and the run
// attribution exist once and could not drift between nightly, backfill and retry.
//
// The function owns its own transaction; callers keep cursor, page and dry-run policy and act on
// the typed outcome. Classification from the outcome is the only way a caller counts a store, a
// reject or a deletion.
//
// Outcomes:
//   parsed     stored; the document parsed and its rows are in the index
//   rejected   stored; the document failed parsing and is kept with a reason
//   deleted    a 403/404 on the fetch was tolerated and the accession is withdrawn
//   skipped    the accession was already known and the caller did not ask to refetch
//   error      the fetch or the store failed; the caller decides whether to continue
//   throttled  EDGAR answered 429; the caller stops discovery and arms the cooldown
//   dry        no fetch was made and nothing was written

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { transaction } from "./db.js";
import { RAW_DIR } from "./config.js";
import { recordDeletedFiling, storeFiling } from "./filings.js";
import { inboxState } from "./repo.js";

export const INTAKE_OUTCOMES = Object.freeze([
  "parsed", "rejected", "deleted", "skipped", "error", "throttled", "dry"
]);

// A 403/404 on one accession is a post-acceptance deletion, not a broken run.
const TOLERATED = new Set([403, 404]);
// An accession in one of these states is refetched unless the caller opts out: a deletion can only
// be noticed by asking again, and a refetch is idempotent through the inbox and row key.
const REFETCHABLE = new Set([null, "fetched", "parsed"]);

const DOCUMENT_BASE = "https://www.sec.gov/Archives/edgar/data";

/** The archive URL of one document, used when a transport does not report its own. */
export function documentUrl(cik, accession, name) {
  return `${DOCUMENT_BASE}/${Number(cik)}/${String(accession).replace(/-/g, "")}/${name ?? ""}`;
}

const rawFileName = (accession) => `${String(accession).replace(/[^0-9A-Za-z-]/g, "")}.xml`;

/**
 * Fetch, store or tolerate the deletion of one candidate accession.
 *
 * @param {{db: import("node:sqlite").DatabaseSync, transport: {fetchAccession:Function},
 *          issuer: {cik:string, ticker?:string}, at: string, rawDir?: string|null,
 *          runId?: number|null, calibration?: boolean, calibrationRun?: number|null,
 *          dryRun?: boolean, refetchKnown?: boolean}} context
 * @param {{accession:string, form?:string, acceptedAt?:string|null}} candidate
 * @returns {Promise<{outcome:string, accession:string, row_keys?:string[],
 *           rejection?:object|null, status?:number, error?:Error}>}
 */
export async function intakeAccession(context, candidate) {
  const {
    db,
    transport,
    issuer,
    at,
    rawDir = RAW_DIR,
    runId = null,
    calibration = false,
    calibrationRun = null,
    dryRun = false,
    refetchKnown = false
  } = context;
  if (!db) throw new Error("intakeAccession needs a database.");
  if (!transport?.fetchAccession) throw new Error("intakeAccession needs a transport with fetchAccession.");
  if (!issuer?.cik) throw new Error("intakeAccession needs the candidate's issuer.");
  if (!candidate?.accession) throw new Error("intakeAccession needs an accession.");
  if (!at) throw new Error("intakeAccession needs an `at` timestamp.");

  const accession = candidate.accession;
  const known = inboxState(db, accession);
  if (!refetchKnown && !REFETCHABLE.has(known)) return { outcome: "skipped", accession };
  if (dryRun) return { outcome: "dry", accession };

  let document;
  try {
    document = await transport.fetchAccession(issuer.cik, accession);
  } catch (err) {
    // 429 is EDGAR's throttle; the caller stops discovery. Everything else that is not a tolerated
    // deletion is that issuer's error and keeps the caller's progress.
    if (err.status === 429) return { outcome: "throttled", accession, error: err };
    if (!TOLERATED.has(err.status)) return { outcome: "error", accession, error: err };
    // Post-acceptance deletions happen; the accession keeps its inbox evidence and leaves the index.
    // The deletion and its attribution commit together or not at all.
    try {
      transaction(db, () => recordDeletedFiling(db, {
        accession,
        cik: issuer.cik,
        ticker: issuer.ticker,
        formType: candidate.form,
        filedAt: candidate.acceptedAt ?? null,
        fetchedAt: at,
        status: err.status,
        ingestRunId: runId
      }));
    } catch (storeError) {
      return { outcome: "error", accession, error: storeError };
    }
    return { outcome: "deleted", accession, status: err.status };
  }

  const rawXml = document?.xml ?? null;
  let rawPath = null;
  if (rawDir) {
    mkdirSync(rawDir, { recursive: true });
    rawPath = join(rawDir, rawFileName(accession));
    writeFileSync(rawPath, rawXml ?? "");
  }
  const rawSha256 = createHash("sha256").update(rawXml ?? "").digest("hex");

  try {
    const stored = transaction(db, () => storeFiling(db, {
      accession,
      cik: issuer.cik,
      ticker: issuer.ticker,
      formType: candidate.form ?? "4",
      filedAt: candidate.acceptedAt ?? null,
      fetchedAt: at,
      rawXml,
      rawPath,
      rawSha256,
      sourceUrl: document?.url ?? documentUrl(issuer.cik, accession, document?.name),
      rawDocumentName: document?.name ?? null,
      ingestRunId: runId,
      calibration: calibration ? 1 : 0,
      calibrationRun
    }));
    return {
      outcome: stored.state === "rejected" ? "rejected" : "parsed",
      accession,
      rejection: stored.rejection ?? null,
      row_keys: stored.row_keys ?? []
    };
  } catch (err) {
    return { outcome: "error", accession, error: err };
  }
}
