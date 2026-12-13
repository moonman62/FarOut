// The one intake seam. Every discovery job fetches one candidate through `intakeCandidate`, so the
// fetch, raw naming and content hash, the store-or-tolerated-deletion decision and the run
// attribution exist once and could not drift between nightly, backfill and retry.
//
// The seam is source-agnostic. The source declares its document kind (and therefore the raw
// extension), fetches bytes from its own URLs, yields the parser, and stores the parsed document.
// A store may return `alert_days` (ticker/ET-day pairs); the seam records the watched alerts after
// the rows exist, so every source shares one alert path.
// The intake seam assumes neither a CIK nor XML: the candidate carries a stable external id and
// the source owns every location detail.
//
// The function owns its own transaction; callers keep cursor, page and dry-run policy and act on
// the typed outcome. Classification from the outcome is the only way a caller counts a store, a
// reject or a deletion.
//
// Outcomes:
//   parsed     stored; the document parsed and its rows are in the index
//   needs_ocr  stored; the document has no text layer yet and is kept for a later OCR pass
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
import { recordStoreAlerts } from "./alerts.js";
import { recordDeletedFiling } from "./filings.js";
import { inboxState } from "./repo.js";
import { getSource } from "./sources/index.js";

export const INTAKE_OUTCOMES = Object.freeze([
  "parsed", "needs_ocr", "rejected", "deleted", "skipped", "error", "throttled", "dry"
]);

// A 403/404 on one document is a post-acceptance deletion, not a broken run.
const TOLERATED = new Set([403, 404]);
// A known document in one of these states is refetched unless the caller opts out: a deletion can
// only be noticed by asking again, and a refetch is idempotent through the inbox and row key.
const REFETCHABLE = new Set([null, "fetched", "parsed"]);

const safeName = (externalId) => String(externalId ?? "").replace(/[^0-9A-Za-z_-]/g, "");

/** The bytes as a buffer, so text and binary documents take the same hash and write path. */
const asBytes = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value ?? "", "utf8"));

/**
 * Fetch, store or tolerate the deletion of one candidate document.
 *
 * @param {{db: import("node:sqlite").DatabaseSync, source: object, transport?: object|null,
 *          at: string, rawDir?: string|null, runId?: number|null, calibration?: boolean,
 *          calibrationRun?: number|null, dryRun?: boolean, refetchKnown?: boolean,
 *          alerts?: boolean}} context
 * @param {{external_id:string, subject?:string, issuer?:{cik?:string, ticker?:string},
 *          form?:string, accepted_at?:string|null}} candidate
 * @returns {Promise<{outcome:string, accession:string, row_keys?:string[],
 *           rejection?:object|null, status?:number, error?:Error}>}
 */
export async function intakeCandidate(context, candidate) {
  const {
    db,
    source,
    transport = null,
    at,
    rawDir = RAW_DIR,
    runId = null,
    calibration = false,
    calibrationRun = null,
    dryRun = false,
    refetchKnown = false,
    alerts = true
  } = context;
  if (!db) throw new Error("intakeCandidate needs a database.");
  if (!source) throw new Error("intakeCandidate needs a source.");
  if (!candidate?.external_id) throw new Error("intakeCandidate needs a candidate external id.");
  if (!at) throw new Error("intakeCandidate needs an `at` timestamp.");

  const accession = String(candidate.external_id);
  const fields = source.descriptor;
  const known = inboxState(db, accession, fields.id);
  if (!refetchKnown && !REFETCHABLE.has(known)) return { outcome: "skipped", accession };
  if (dryRun) return { outcome: "dry", accession };

  let document;
  try {
    document = await source.fetch(transport, candidate);
  } catch (err) {
    // 429 is EDGAR's throttle; the caller stops discovery. Everything else that is not a tolerated
    // deletion is that document's error and keeps the caller's progress.
    if (err.status === 429) return { outcome: "throttled", accession, error: err };
    if (!TOLERATED.has(err.status)) return { outcome: "error", accession, error: err };
    // Post-acceptance deletions happen; the document keeps its inbox evidence and leaves the index.
    // The deletion and its attribution commit together or not at all.
    try {
      const record = source.recordDeleted ?? recordDeletedFiling;
      transaction(db, () => record(db, {
        accession,
        cik: candidate.issuer?.cik ?? candidate.cik ?? null,
        subject: candidate.subject ?? null,
        ticker: candidate.issuer?.ticker ?? null,
        formType: candidate.form ?? null,
        filedAt: candidate.accepted_at ?? null,
        fetchedAt: at,
        status: err.status,
        ingestRunId: runId,
        sourceId: fields.id,
        provenanceFloor: fields.provenance_floor
      }));
    } catch (storeError) {
      return { outcome: "error", accession, error: storeError };
    }
    return { outcome: "deleted", accession, status: err.status };
  }

  const bytes = asBytes(document?.bytes);
  let rawPath = null;
  if (rawDir) {
    mkdirSync(rawDir, { recursive: true });
    rawPath = join(rawDir, `${source.descriptor.id}-${safeName(accession)}.${source.document.extension}`);
    writeFileSync(rawPath, bytes);
  }
  const rawSha256 = createHash("sha256").update(bytes).digest("hex");
  const sourceUrl = document?.url ?? source.documentUrl(candidate, context);

  // The source dispatches its own parser; the seam never knows the document format. A parser may
  // await a document-text seam (the House PDF), so it is awaited here and not assumed synchronous.
  let parsed;
  try {
    parsed = await source.parse(bytes, candidate, { ...context, rawPath, sourceUrl });
  } catch (err) {
    return { outcome: "error", accession, error: err };
  }

  // A source may need to prepare data the store reads (the House trade-date close). It runs after
  // the parse, before the store transaction, and its failures are the caller's price errors rather
  // than a lost document. The seam stays source-agnostic: only a declared hook is called.
  let priceErrors = [];
  let unpriced = [];
  if (typeof source.price === "function") {
    try {
      const prepared = await source.price(db, {
        candidate, parsed, at, prices: context.prices ?? null, rawPath, sourceUrl,
        calibration: context.calibration ?? 0
      });
      priceErrors = prepared?.errors ?? [];
      unpriced = prepared?.unpriced ?? [];
    } catch (err) {
      priceErrors = [{ ticker: null, message: err.message }];
    }
  }

  try {
    const stored = transaction(db, () => {
      const result = source.store(db, {
        candidate,
        parsed,
        bytes,
        fetchedAt: at,
        rawPath,
        rawSha256,
        sourceUrl,
        rawDocumentName: document?.name ?? null,
        ingestRunId: runId,
        calibration: calibration ? 1 : 0,
        calibrationRun,
        source: fields
      });
      // Alerts are counted from stored rows after supersession has landed, so an amendment replaces
      // its original rather than adding to it. The source reports which ticker/day pairs it touched.
      // A backfill turns the recount off: calibration rows are prior evidence, and a rerun must not
      // rewrite or clear an alert a nightly's forward row already stands on.
      if (result.state === "parsed" && alerts) {
        recordStoreAlerts(db, {
          alertDays: result.alert_days ?? [],
          at,
          runId,
          amends: result.amendment_of ?? null
        });
      }
      return result;
    });
    const outcome = stored.state === "needs_ocr"
      ? "needs_ocr"
      : stored.state === "rejected" ? "rejected" : "parsed";
    return {
      outcome,
      accession,
      rejection: stored.rejection ?? null,
      row_keys: stored.row_keys ?? [],
      price_errors: priceErrors,
      unpriced
    };
  } catch (err) {
    return { outcome: "error", accession, error: err };
  }
}

/**
 * The historical Form 4 entry shape: `{accession, form, accepted_at}` with an `issuer` in the
 * context. New callers should pass a source and a full candidate to `intakeCandidate`.
 */
export async function intakeAccession(context, candidate) {
  const source = context.source ?? getSource("sec-form4");
  const normalized = source.candidateFrom ? source.candidateFrom(context, candidate) : candidate;
  return intakeCandidate({ ...context, source }, normalized);
}

