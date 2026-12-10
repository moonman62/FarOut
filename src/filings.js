// Filing inbox and store. Every fetched accession is recorded exactly once with its parse state;
// a parse failure is a typed rejection, never a crash. Signals are written through repo.ingestSignal
// so a rerun is idempotent. Ticket 04 calls storeFiling from discovery; ticket 05 extends it with
// amendment supersession and 403/404 deletion tolerance.

import { ownerActorId, parseForm4 } from "./form4.js";
import {
  accessionAlertDays, accessionOwnerCiks, accessionRowContent, amendmentCandidates, inboxRow, ingestSignal,
  markAccessionDeleted, rawClose, recentSameDirectionSignals, supersedeAccession, updateSignalDerived
} from "./repo.js";
import { recordWatchedAlert, refreshWatchedAlert } from "./alerts.js";
import { transaction } from "./db.js";
import { AIX2, ALERT_MIN_STRENGTH } from "./config.js";
import { etDate } from "./market-calendar.js";
import { deriveStrength, inferCrowding, isPriced } from "./scoring.js";

const padCik = (cik) => String(cik ?? "").replace(/\D/g, "").padStart(10, "0").slice(-10);

const DOCUMENT_BASE = "https://www.sec.gov/Archives/edgar/data";

function directoryUrl(cik, accession) {
  return `${DOCUMENT_BASE}/${Number(cik)}/${String(accession).replace(/-/g, "")}/`;
}

/**
 * Keep the issuer row alive without clobbering a priced row a universe refresh or ticket 06 wrote.
 * A zero-price stub is not truth: it follows the newest filing's CIK, so ticker reuse does not
 * leave the desk pointing at the old issuer. Ticket 06 fills the prices and market cap in.
 */
function ensureIssuer(db, { ticker, name, cik }) {
  db.prepare(`
    INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares, avg_volume,
      price, price_5d_ago, description)
    VALUES(?, ?, 'Unknown', 'Unknown', ?, 0, 0, 0, 0, 0, 'Discovered from a live filing.')
    ON CONFLICT(ticker) DO UPDATE SET
      cik = excluded.cik,
      name = CASE WHEN issuers.market_cap = 0 THEN excluded.name ELSE issuers.name END
    WHERE issuers.market_cap = 0`)
    .run(ticker, name || ticker, cik);
}

/** One actor per reporting-owner CIK; role and issuer stay on the signal and the role table. */
function ensureActor(db, owner, issuerCik, issuerName, at) {
  const id = ownerActorId(owner);
  db.prepare(`
    INSERT INTO actors(id, name, kind, role, org, alpha, hit_rate, sample_size, bio)
    VALUES(?, ?, 'insider', ?, ?, 0.5, 0.5, 0, 'Reporting owner from a live Form 4.')
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = excluded.role, org = excluded.org`)
    .run(id, owner.name, owner.role, issuerName ?? null);

  if (owner.cik) {
    db.prepare(`
      INSERT INTO actor_roles(actor_cik, issuer_cik, role, first_seen_at, last_seen_at)
      VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(actor_cik, issuer_cik, role) DO UPDATE SET last_seen_at = excluded.last_seen_at`)
      .run(owner.cik, padCik(issuerCik), owner.role, at, at);
  }
  return id;
}

/** Every owner is retained; the parser links only the first (lead) owner to its signal. */
function ensureActors(db, owners, issuerCik, issuerName, at) {
  for (const owner of owners) ensureActor(db, owner, issuerCik, issuerName, at);
}

function upsertInbox(db, filing, state, extra = {}) {
  const fetchedAt = filing.fetchedAt;
  db.prepare(`
    INSERT INTO filings_inbox(accession, cik, ticker, form_type, filed_at, fetched_at, state,
      reject_reason, note, raw_path, document_url, period_of_report, original_submission_date,
      deleted_at, amendment_of)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(accession) DO UPDATE SET
      cik = excluded.cik, ticker = COALESCE(excluded.ticker, filings_inbox.ticker),
      form_type = excluded.form_type, filed_at = COALESCE(excluded.filed_at, filings_inbox.filed_at),
      state = CASE
        WHEN excluded.state = 'parsed' AND filings_inbox.superseded_by IS NOT NULL
        THEN 'superseded' ELSE excluded.state END,
      reject_reason = excluded.reject_reason, note = excluded.note,
      raw_path = COALESCE(excluded.raw_path, filings_inbox.raw_path),
      raw_pruned_at = CASE WHEN excluded.raw_path IS NOT NULL THEN NULL ELSE filings_inbox.raw_pruned_at END,
      document_url = COALESCE(excluded.document_url, filings_inbox.document_url),
      period_of_report = COALESCE(excluded.period_of_report, filings_inbox.period_of_report),
      original_submission_date = COALESCE(excluded.original_submission_date, filings_inbox.original_submission_date),
      deleted_at = excluded.deleted_at,
      amendment_of = COALESCE(excluded.amendment_of, filings_inbox.amendment_of)`)
    .run(
      filing.accession.trim(), padCik(filing.cik), filing.ticker ?? null, filing.formType ?? "4",
      filing.filedAt ?? null, fetchedAt, state, extra.rejectReason ?? null, extra.note ?? null,
      filing.rawPath ?? null, filing.sourceUrl ?? directoryUrl(filing.cik, filing.accession),
      extra.periodOfReport ?? null, extra.originalSubmissionDate ?? null, extra.deletedAt ?? null,
      extra.amendmentOf ?? null
    );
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
function applyAmendment(db, { accession, document, signals, filedAt, at }) {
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

  let original = null;
  let restated = 0;
  let withdrawn = 0;
  for (const candidate of candidates) {
    const candidateRows = rows.get(candidate.accession);
    const matched = candidateRows.filter((row) => amended.has(rowSignature(row))).length;
    restated += matched;
    withdrawn += candidateRows.length - matched;
    original ??= candidate.accession;
    supersedeAccession(db, {
      accession: candidate.accession,
      supersededBy: accession,
      note: `Superseded by ${accession}: ${matched} row(s) restated, ${candidateRows.length - matched} withdrawn.`,
      at
    });
  }

  // A refetch of an older 4/A after a newer one already landed must not put its rows back.
  const newer = candidates
    .filter((candidate) => candidate.form_type === "4/A" && Date.parse(candidate.filed_at) > Date.parse(filedAt ?? ""))
    .at(-1);
  return { original, restated, withdrawn, superseder: newer?.accession ?? null };
}

/**
 * Finish the derived strength, crowding and cluster once the store can see the issuer's recent
 * filings. A purchase that becomes the third same-direction filing inside five trading days is a
 * `cluster_buy` floored at 4; the earlier rows of the cluster are refreshed too, so the result does
 * not depend on arrival order. Crowding uses the 30-day same-direction filing count.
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
      const crowding = inferCrowding({ driftRatio: 0, repeatFilings: repeats });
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
  if (kind !== "cluster_buy" || !title) return title;
  return title.replace(/open-market purchase/, "cluster purchase");
}

/**
 * Record one fetched filing and, when it parses, its signals.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{accession:string, cik:string, ticker?:string, formType?:string, filedAt?:string,
 *          fetchedAt:string, rawXml:string|null, rawPath?:string, sourceUrl?:string,
 *          rawDocumentName?:string, ingestRunId?:number|null}} filing
 * @returns {{state:string, rejection:object|null, warnings:object[], row_keys:string[],
 *           amendment_of:string|null}}
 */
export function storeFiling(db, filing) {
  return transaction(db, () => {
    const accession = String(filing.accession ?? "").trim();
    if (!accession) throw new Error("storeFiling needs an accession.");
    if (!filing.fetchedAt) throw new Error("storeFiling needs a fetchedAt timestamp.");

    const parsed = parseForm4(filing.rawXml, {
      accession,
      acceptanceAt: filing.filedAt,
      issuerCik: filing.cik,
      ticker: filing.ticker,
      rawPath: filing.rawPath,
      sourceUrl: filing.sourceUrl,
      rawDocumentName: filing.rawDocumentName
    });

    const base = { ...filing, accession };
    const existing = inboxRow(db, accession);
    // A 4/A replaces the rows it restates; the original and any earlier amendment stay as history.
    const supersession = parsed.ok && parsed.filing.documentType === "4/A"
      ? applyAmendment(db, {
        accession, document: parsed.filing, signals: parsed.signals, filedAt: filing.filedAt, at: filing.fetchedAt
      })
      : null;
    const superseder = supersession?.superseder ?? existing?.superseded_by ?? null;
    const amendmentNote = supersession
      ? `Amends ${supersession.original}: ${supersession.restated} row(s) restated, ${supersession.withdrawn} withdrawn.`
      : null;

    upsertInbox(db, base, parsed.ok ? "parsed" : "rejected", {
      rejectReason: parsed.ok ? null : parsed.rejection.message,
      note: parsed.ok
        ? [parsed.warnings.map((w) => w.message).join(" "), amendmentNote].filter(Boolean).join(" ") || null
        : null,
      amendmentOf: supersession?.original ?? null,
      periodOfReport: parsed.ok ? parsed.filing.periodOfReport : null,
      originalSubmissionDate: parsed.ok ? parsed.filing.dateOfOriginalSubmission : null
    });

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
      // The lead owner's role at filing time, so calibration keeps the role the filing carried
      // even after the actor is seen later in another role.
      signal.actor_role = document.owners[0].role;
    }
    ensureIssuer(db, { ticker: document.ticker, name: document.issuerName, cik: document.issuerCik });
    ensureActors(db, document.owners, document.issuerCik, document.issuerName, filing.fetchedAt);

    const leadRole = document.owners[0].role;
    for (const signal of signals) {
      // parseForm4's serialized owner ids match ensureActor's ids; only the lead is linked.
      signal.actor_id = ownerActorId(document.owners[0]);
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

    db.prepare("UPDATE filings_inbox SET ticker = ? WHERE accession = ?").run(document.ticker, accession);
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
export function recordDeletedFiling(db, { accession, cik, ticker, formType, filedAt, fetchedAt, status, ingestRunId = null }) {
  return transaction(db, () => {
    const trimmed = String(accession ?? "").trim();
    if (!trimmed) throw new Error("recordDeletedFiling needs an accession.");
    if (!fetchedAt) throw new Error("recordDeletedFiling needs a fetchedAt timestamp.");
    const note = `HTTP ${status} on re-fetch (tolerated post-acceptance deletion).`;
    upsertInbox(db, { accession: trimmed, cik, ticker, formType, filedAt, fetchedAt }, "deleted", {
      note,
      deletedAt: fetchedAt
    });
    const withdrawn = markAccessionDeleted(db, { accession: trimmed, note, at: fetchedAt });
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
    provenance_url: row.document_url ?? directoryUrl(row.cik, row.accession)
  };
}

export function listFilings(db, { state, ticker, limit = 50, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (state) { where.push("state = ?"); params.push(state); }
  if (ticker) { where.push("ticker = ?"); params.push(String(ticker).toUpperCase()); }
  return db.prepare(`
    SELECT * FROM filings_inbox ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY fetched_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map(mapInbox);
}

export function filingCounts(db) {
  const counts = { fetched: 0, parsed: 0, rejected: 0, superseded: 0, deleted: 0 };
  for (const row of db.prepare("SELECT state, COUNT(*) AS n FROM filings_inbox GROUP BY state").all()) {
    if (row.state in counts) counts[row.state] = row.n;
  }
  return counts;
}

export function getFiling(db, accession) {
  const row = db.prepare("SELECT * FROM filings_inbox WHERE accession = ?").get(accession);
  return row ? mapInbox(row) : null;
}
