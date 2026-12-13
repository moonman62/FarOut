// Filing inbox and store. Every fetched accession is recorded exactly once with its parse state;
// a parse failure is a typed rejection, never a crash. Signals are written through repo.ingestSignal
// so a rerun is idempotent. The intake seam calls storeFiling with the raw path and content hash;
// a 403/404 on re-fetch is recorded through recordDeletedFiling.

import { ownerActorId, parseForm4 } from "./form4.js";
import {
  accessionAlertDays, accessionOwnerCiks, accessionRowContent, amendmentCandidates, filingStateCounts,
  filingRows, inboxRow, ingestSignal, latestClose, markAccessionDeleted, rawClose,
  recentSameDirectionSignals, restoreAccession, setInboxSupersededBy, setInboxTicker,
  supersedeAccession, updateSignalDerived, upsertActor, upsertActorRole, upsertInboxRow, upsertIssuerStub
} from "./repo.js";
import { recordWatchedAlert, refreshWatchedAlert } from "./alerts.js";
import { transaction } from "./db.js";
import { AIX2, ALERT_MIN_STRENGTH, LIVE_METHODOLOGY_VERSION } from "./config.js";
import { etDate } from "./market-calendar.js";
import { deriveStrength, directionSign, entryPrice, inferCrowding, isPriced, kindParams } from "./scoring.js";

const padCik = (cik) => String(cik ?? "").replace(/\D/g, "").padStart(10, "0").slice(-10);

const DOCUMENT_BASE = "https://www.sec.gov/Archives/edgar/data";

function directoryUrl(cik, accession) {
  return `${DOCUMENT_BASE}/${Number(cik)}/${String(accession).replace(/-/g, "")}/`;
}

/** Keep the issuer row alive without clobbering a priced row a universe refresh wrote. */
function ensureIssuer(db, issuer) {
  upsertIssuerStub(db, issuer);
}

/** One actor per reporting-owner CIK; role and issuer stay on the signal and the role table. */
function ensureActor(db, owner, issuerCik, issuerName, at, actorKey = ownerActorId) {
  const id = actorKey(owner);
  upsertActor(db, { id, name: owner.name, role: owner.role, org: issuerName });
  if (owner.cik) {
    upsertActorRole(db, { actorCik: owner.cik, issuerCik: padCik(issuerCik), role: owner.role, at });
  }
  return id;
}

/** Every owner is retained; the parser links only the first (lead) owner to its signal. */
function ensureActors(db, owners, issuerCik, issuerName, at, actorKey = ownerActorId) {
  for (const owner of owners) ensureActor(db, owner, issuerCik, issuerName, at, actorKey);
}

function upsertInbox(db, filing, state, extra = {}) {
  upsertInboxRow(db, {
    ...filing,
    accession: filing.accession.trim(),
    cik: filing.cik ? padCik(filing.cik) : null,
    subject: filing.subject ?? filing.cik ?? null,
    sourceUrl: extra.sourceUrl ?? filing.sourceUrl ?? (filing.cik ? directoryUrl(filing.cik, filing.accession) : null)
  }, state, extra);
}

const sameOwnerSet = (a, b) => a.size > 0 && a.size === b.size && [...a].every((cik) => b.has(cik));

const rowSignature = (row) => `${row.table}|${row.kind}|${row.informed_at}|${row.shares}`;

/**
 * Supersede the filings a 4/A restates. Candidates must agree on issuer, period, owner set and
 * original submission date, and share at least one row; every candidate (including earlier
 * amendments in the chain) is retained and points at the newest document. Rows the amendment no
 * longer carries are withdrawn simply by not being repeated.
 *
 * @returns {{original:string|null, restated:number, withdrawn:number, superseder:string|null}|null}
 */
function applyAmendment(db, { accession, document, signals, filedAt, at, sourceId = null }) {
  const owners = new Set(document.owners.map((owner) => owner.cik).filter(Boolean));
  const candidates = amendmentCandidates(db, {
    cik: padCik(document.issuerCik),
    periodOfReport: document.periodOfReport,
    originalSubmissionDate: document.dateOfOriginalSubmission,
    excludeAccession: accession
  }).filter((candidate) => sameOwnerSet(accessionOwnerCiks(db, candidate.accession), owners));
  if (!candidates.length) return null;

  const amended = new Set(signals.map(rowSignature));
  const rows = new Map(candidates.map((candidate) => [candidate.accession, accessionRowContent(db, candidate.accession)]));
  if (!candidates.some((candidate) => rows.get(candidate.accession).some((row) => amended.has(rowSignature(row))))) return null;

  // The newest document in the chain wins, ordered by submission (acceptance) time. A refetch of an
  // older 4/A after a newer one already landed must not put its rows back; the accession breaks an
  // equal-time tie deterministically. Every loser points at the winner, so the chain stays acyclic.
  const chain = [
    ...candidates.map((candidate) => ({ accession: candidate.accession, filed_at: candidate.filed_at })),
    { accession, filed_at: filedAt ?? null }
  ].sort((a, b) => (Date.parse(a.filed_at ?? "") || 0) - (Date.parse(b.filed_at ?? "") || 0)
    || a.accession.localeCompare(b.accession));
  const winner = chain.at(-1);

  let original = null;
  let restated = 0;
  let withdrawn = 0;
  for (const candidate of candidates) {
    const candidateRows = rows.get(candidate.accession);
    const matched = candidateRows.filter((row) => amended.has(rowSignature(row))).length;
    restated += matched;
    withdrawn += candidateRows.length - matched;
    original ??= candidate.accession;
    if (candidate.accession === winner.accession) {
      restoreAccession(db, candidate.accession, sourceId);
      continue;
    }
    supersedeAccession(db, {
      accession: candidate.accession,
      supersededBy: winner.accession,
      note: `Superseded by ${winner.accession}: ${matched} row(s) restated, ${candidateRows.length - matched} withdrawn.`,
      at,
      sourceId
    });
  }

  return {
    original,
    restated,
    withdrawn,
    // Null when the incoming document itself won; otherwise the accession that supersedes it.
    superseder: winner.accession === accession ? null : winner.accession
  };
}

/**
 * Realized drift as a multiple of the kind's expected move, from the entry price and the latest
 * cached close. No usable close means ratio 0 (base crowding), never a guessed price. Read-time
 * inference in scoring stays the authority; this is only the stored seed.
 */
function driftRatioFor(db, ticker, signal) {
  const entry = entryPrice(signal);
  const close = Number(latestClose(db, ticker));
  if (entry == null || !Number.isFinite(close) || close <= 0) return 0;
  const expected = kindParams(signal.kind, LIVE_METHODOLOGY_VERSION).expected;
  if (!(expected > 0)) return 0;
  return directionSign(signal.direction) * (close / entry - 1) / expected;
}

/**
 * Keep the derived strength, crowding and cluster once the store can see the issuer's recent
 * filings. A third same-direction filing inside five trading days becomes a cluster — `cluster_buy`
 * for purchases, `cluster_sell` for sales — floored at 4; the earlier rows of the cluster are
 * refreshed too, so the result does not depend on arrival order. Crowding uses realized drift and
 * the 30-day same-direction count.
 */
function applyClusterAndCrowding(db, ticker, group, leadRole) {
  const byDirection = new Map();
  const refreshedPeers = [];
  for (const signal of group) {
    if (!byDirection.has(signal.direction)) byDirection.set(signal.direction, []);
    byDirection.get(signal.direction).push(signal);
  }

  for (const [direction, rows] of byDirection) {
    const latest = rows.map((s) => s.observed_at).filter(Boolean).sort().at(-1);
    if (!latest) continue;
    const sinceDay = new Date(Date.parse(latest) - AIX2.repeatWindowDays * 86_400_000).toISOString().slice(0, 10);
    const peers = recentSameDirectionSignals(db, { ticker, direction, sinceDay });
    const pool = [...peers, ...rows];
    const repeats = new Set(pool.filter(isPriced).map((row) => row.accession ?? row.row_key)).size;

    for (const row of pool) {
      const fresh = rows.includes(row);
      const derived = deriveStrength(row, { role: fresh ? leadRole : row.actor_role, peers: pool });
      const crowding = inferCrowding({ driftRatio: driftRatioFor(db, ticker, row), repeatFilings: repeats });
      const title = clusterTitle(row.title, derived.kind);
      if (fresh) {
        row.strength = derived.strength;
        row.kind = derived.kind;
        row.crowding = crowding;
        row.title = title;
      } else {
        updateSignalDerived(db, row.row_key, { strength: derived.strength, kind: derived.kind, crowding, title });
        // A peer raised to qualifying strength by this filing needs its own day's alert too.
        if (derived.strength >= ALERT_MIN_STRENGTH) refreshedPeers.push(row);
      }
    }
  }
  return refreshedPeers;
}

function clusterTitle(title, kind) {
  if (!title) return title;
  if (kind === "cluster_buy") return title.replace(/open-market purchase/, "cluster purchase");
  if (kind === "cluster_sell") return title.replace(/open-market sale|10b5-1 plan sale/, "cluster sale");
  return title;
}

/**
 * Record one fetched filing and, when it parses, its signals.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{accession:string, cik:string, ticker?:string, formType?:string, filedAt?:string,
 *          fetchedAt:string, rawXml:string|null, rawPath?:string, rawSha256?:string, sourceUrl?:string,
 *          rawDocumentName?:string, ingestRunId?:number|null}} filing
 * @param {object} [options] `parsed` lets the source dispatch its own parser once; `source` copies
 *        the declaring descriptor's trust properties onto the inbox and every signal.
 * @returns {{state:string, rejection:object|null, warnings:object[], row_keys:string[],
 *           amendment_of:string|null}}
 */
export function storeFiling(db, filing, { parsed: supplied = null, source = null, actorKey = ownerActorId } = {}) {
  return transaction(db, () => {
    const accession = String(filing.accession ?? "").trim();
    if (!accession) throw new Error("storeFiling needs an accession.");
    if (!filing.fetchedAt) throw new Error("storeFiling needs a fetchedAt timestamp.");

    const parsed = supplied ?? parseForm4(filing.rawXml, {
      accession,
      acceptanceAt: filing.filedAt,
      issuerCik: filing.cik,
      ticker: filing.ticker,
      rawPath: filing.rawPath,
      sourceUrl: filing.sourceUrl,
      rawDocumentName: filing.rawDocumentName
    });

    const base = {
      ...filing,
      accession,
      sourceId: source?.id ?? null,
      provenanceFloor: source?.provenance_floor ?? null
    };
    const existing = inboxRow(db, accession);
    // A 4/A replaces the rows it restates; the original and any earlier amendment stay as history.
    const supersession = parsed.ok && parsed.filing.documentType === "4/A"
      ? applyAmendment(db, {
        accession, document: parsed.filing, signals: parsed.signals, filedAt: filing.filedAt,
        at: filing.fetchedAt, sourceId: source?.id ?? null
      })
      : null;
    const superseder = supersession?.superseder ?? existing?.superseded_by ?? null;
    const amendmentNote = supersession
      ? `Amends ${supersession.original}: ${supersession.restated} row(s) restated, ${supersession.withdrawn} withdrawn.`
      : null;
    // An older amendment fetched after a newer one is itself superseded by that newer document.
    const inboxState = parsed.ok ? (superseder ? "superseded" : "parsed") : "rejected";

    upsertInbox(db, base, inboxState, {
      rejectReason: parsed.ok ? null : parsed.rejection.message,
      note: parsed.ok
        ? [parsed.warnings.map((w) => w.message).join(" "), amendmentNote].filter(Boolean).join(" ") || null
        : null,
      amendmentOf: supersession?.original ?? null,
      periodOfReport: parsed.ok ? parsed.filing.periodOfReport : null,
      originalSubmissionDate: parsed.ok ? parsed.filing.dateOfOriginalSubmission : null
    });
    if (parsed.ok && superseder) setInboxSupersededBy(db, accession, superseder, source?.id ?? null);

    if (!parsed.ok) {
      return { state: "rejected", rejection: parsed.rejection, warnings: [], row_keys: [], amendment_of: null };
    }

    const { filing: document, signals } = parsed;
    for (const signal of signals) {
      signal.superseded_by = superseder;
      signal.withdrawn_at = null;
      signal.ingest_run_id = filing.ingestRunId ?? null;
      signal.calibration = filing.calibration ? 1 : 0;
      signal.calibration_run = filing.calibrationRun ?? null;
      // The source's declared contract, never a source-id branch downstream.
      if (source) {
        signal.source_id = source.id;
        signal.provenance_floor = source.provenance_floor;
        signal.reliability_discount = source.reliability_discount;
        signal.eligibility_rule = source.eligibility_rule;
        signal.expected_move = source.expected_move;
        signal.lag_kind = source.lag_kind;
        signal.lens = source.lens;
        signal.provenance_quality = Math.max(Number(signal.provenance_quality) || 0, source.provenance_floor);
      }
      // The lead owner's role at filing time, so calibration keeps the role the filing carried
      // even after the actor is seen later in another role.
      signal.actor_role = document.owners[0].role;
    }
    ensureIssuer(db, { ticker: document.ticker, name: document.issuerName, cik: document.issuerCik });
    ensureActors(db, document.owners, document.issuerCik, document.issuerName, filing.fetchedAt, actorKey);

    const leadRole = document.owners[0].role;
    for (const signal of signals) {
      // parseForm4's serialized owner ids match ensureActor's ids; only the lead is linked.
      signal.actor_id = actorKey(document.owners[0]);
      // A P/S row may omit its reported price. Use the transaction day's cached raw close and
      // leave the fallback flag set rather than inventing a value when the bar is absent.
      if (signal.price_usd == null && signal.shares != null) {
        const close = rawClose(db, signal.ticker, signal.informed_at);
        if (close != null) {
          signal.price_usd = close;
          signal.price_at_disclosure = close;
          signal.value_usd = signal.shares * close;
        }
      }
      // The parser could not see other filings; finish the derivation with the resolved value.
      signal.strength = deriveStrength(signal, { role: leadRole }).strength;
    }

    const refreshedPeers = applyClusterAndCrowding(db, document.ticker, signals, leadRole);
    for (const signal of signals) ingestSignal(db, signal);

    // Alert after supersession and after the rows exist: the count reads the stored index, so an
    // amendment replaces its original instead of adding to it, and a rerun updates one row.
    const amends = supersession?.original ?? null;
    for (const day of new Set(signals.map((signal) => signal.observed_at && etDate(new Date(signal.observed_at))).filter(Boolean))) {
      recordWatchedAlert(db, { ticker: document.ticker, day, at: filing.fetchedAt, amends, runId: filing.ingestRunId ?? null });
    }
    // Cluster rewriting raised an earlier filing's day; that day is newly high-strength too.
    for (const peer of refreshedPeers) {
      if (peer.observed_at) {
        recordWatchedAlert(db, {
          ticker: document.ticker,
          day: etDate(new Date(peer.observed_at)),
          at: filing.fetchedAt,
          runId: filing.ingestRunId ?? null
        });
      }
    }

    setInboxTicker(db, accession, document.ticker, source?.id ?? null);
    return {
      state: "parsed",
      rejection: null,
      warnings: parsed.warnings,
      row_keys: signals.map((s) => s.row_key),
      amendment_of: supersession?.original ?? null
    };
  });
}

/**
 * A previously accepted accession now answers 403/404. Keep the inbox evidence, date the deletion
 * and withdraw the accession's rows from the index; a run never fails on this.
 */
export function recordDeletedFiling(db, {
  accession, cik = null, subject = null, ticker, formType, filedAt, fetchedAt, status, ingestRunId = null,
  sourceId = "sec-form4", provenanceFloor = null
}) {
  return transaction(db, () => {
    const trimmed = String(accession ?? "").trim();
    if (!trimmed) throw new Error("recordDeletedFiling needs an accession.");
    if (!fetchedAt) throw new Error("recordDeletedFiling needs a fetchedAt timestamp.");
    const note = `HTTP ${status} on re-fetch (tolerated post-acceptance deletion).`;
    upsertInbox(db, {
      accession: trimmed, cik, subject, ticker, formType, filedAt, fetchedAt, sourceId, provenanceFloor
    }, "deleted", {
      note,
      deletedAt: fetchedAt
    });
    const withdrawn = markAccessionDeleted(db, { accession: trimmed, note, at: fetchedAt, sourceId });
    // No new alert for a deletion; an alert already standing for that day is recounted so the
    // withdrawn rows leave its body too.
    for (const pair of accessionAlertDays(db, trimmed)) {
      refreshWatchedAlert(db, { ticker: pair.ticker, day: etDate(new Date(pair.observed_at)), at: fetchedAt, runId: ingestRunId });
    }
    return { state: "deleted", withdrawn };
  });
}

function mapInbox(row) {
  return {
    id: row.id,
    accession: row.accession,
    cik: row.cik,
    ticker: row.ticker,
    form_type: row.form_type,
    filed_at: row.filed_at,
    fetched_at: row.fetched_at,
    state: row.state,
    reject_reason: row.reject_reason,
    note: row.note,
    raw_path: row.raw_path,
    raw_pruned_at: row.raw_pruned_at ?? null,
    amendment_of: row.amendment_of,
    original_submission_date: row.original_submission_date ?? null,
    superseded_by: row.superseded_by,
    deleted_at: row.deleted_at ?? null,
    provenance_url: row.document_url ?? (row.cik ? directoryUrl(row.cik, row.accession) : null)
  };
}

export function listFilings(db, { state, ticker, limit = 50, offset = 0 } = {}) {
  return filingRows(db, { state, ticker, limit, offset }).map(mapInbox);
}

export function filingCounts(db) {
  return filingStateCounts(db);
}

export function getFiling(db, accession) {
  const row = inboxRow(db, accession);
  return row ? mapInbox(row) : null;
}
