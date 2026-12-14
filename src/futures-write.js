// The write shape every futures source shares: an inbox row, the reject-or-advance decision, the signal
// rows derived from facts, and the counts a caller reports.
//
// Three sources had grown this tail separately and the copies had already drifted — one used a variable
// before declaring it, so every rejected report threw instead of recording the rejection. The seam is
// here rather than in the arithmetic: `physicals.js` and `cohort-signals.js` keep deciding *what* the
// facts are, and this module only knows how a fact becomes a row.

import { KINDS } from "./config.js";
import { physicalSignal } from "./physical-signal.js";
import { ingestSignal, upsertInboxRow } from "./repo.js";

/** The inbox row both paths start from. */
function baseOf(record) {
  const item = record.candidate;
  return {
    accession: String(item.external_id),
    cik: null,
    subject: item.subject ?? null,
    formType: item.form ?? "FUTURES",
    filedAt: item.accepted_at ?? null,
    fetchedAt: record.fetchedAt,
    rawPath: record.rawPath ?? null,
    rawSha256: record.rawSha256 ?? null,
    sourceUrl: record.sourceUrl,
    sourceId: record.source.id,
    provenanceFloor: record.source.provenance_floor
  };
}

/**
 * Record a rejected document and hold the cursor. Thrown, not returned: the caller's cursor must not
 * move past a document nobody could read.
 */
export function rejectFuturesDocument(db, record, { day }) {
  const why = record.parsed?.rejection ?? { code: "malformed_document", message: "unreadable document" };
  upsertInboxRow(db, baseOf(record), "rejected", { rejectReason: `${why.code}: ${why.message}`, periodOfReport: day });
  throw new Error(`The ${day} document was rejected (${why.code}); the cursor was not moved.`);
}

/**
 * Store a parsed document: one signal row per fact, then the inbox note.
 *
 * A fact is `{ kind, ratio, detail, excerpt, title?, informedAt?, publication? }`. The title defaults to
 * the kind's own label, so a new kind needs no new copy branch here. The caller's extra writes (series
 * rows) run first, before any signal.
 */
export function writeFuturesDocument(db, record, {
  day, contract, facts = [], observedAt, publication, anticipatory = 1, sourceKind,
  onAccept = () => {}, note = ""
}) {
  const base = baseOf(record);
  onAccept(base);

  const emitted = [];
  for (const fact of facts) {
    // A root read with no live contract has nothing to hang on; the caller's note counts it.
    if (!contract) break;
    const signal = physicalSignal({
      source: record.source,
      facts: fact,
      contract,
      day,
      informedAt: fact.informedAt ?? day,
      observedAt,
      publication: fact.publication ?? publication,
      anticipatory,
      sourceKind,
      sourceUrl: record.sourceUrl,
      title: fact.title ?? KINDS[fact.kind]?.label ?? fact.kind,
      detail: fact.detail,
      excerpt: fact.excerpt ?? {}
    });
    ingestSignal(db, signal);
    emitted.push(signal);
  }

  upsertInboxRow(db, base, "parsed", { note, periodOfReport: day });
  return {
    state: "parsed",
    rejection: null,
    row_keys: emitted.map((signal) => signal.external_id),
    alert_days: [...new Set(emitted.map((signal) => signal.ticker))].map((ticker) => ({ ticker, day }))
  };
}

/** Write only the inbox note, for a document whose signals were already written. */
export function writeFuturesNote(db, record, { day, note }) {
  upsertInboxRow(db, baseOf(record), "parsed", { note, periodOfReport: day });
}

/** Record an empty publication: a real day with nothing on it is a fact, not a failure. */
export function writeEmptyFuturesDocument(db, record, { day, note }) {
  upsertInboxRow(db, baseOf(record), "parsed", { note, periodOfReport: day });
  return { state: "parsed", rejection: null, row_keys: [], alert_days: [] };
}
