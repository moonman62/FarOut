// Watchlist alert generation. Ingest calls this inside the store transaction, after supersession
// and derived strength have landed, so the row it counts is the row the index will keep.
//
// The rule is append-only with a (ticker, day) uniqueness guard: a day gets one alert row, never a
// second, and later qualifying signals only recount the body from stored rows. A tolerated deletion
// refreshes an existing alert; it never creates one.

import { ALERT_CRITICAL_STRENGTH, ALERT_MIN_STRENGTH } from "./config.js";
import { etDate } from "./market-calendar.js";
import { alertEligible } from "./scoring.js";
import {
  alertForDay, insertAlert, isWatched, liveQualifyingSignals, updateAlert
} from "./repo.js";

const levelFor = (strength) => (strength >= ALERT_CRITICAL_STRENGTH ? "critical" : "high");

// The desk's day is the New York day the run belongs to, not the UTC date an acceptance that
// crosses midnight would fall on. A UTC day can cover at most two ET dates.
const nextUtcDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const alertDayFor = (observedAt) => etDate(new Date(observedAt));

function bodyFor({ count, day, rows, prior, amends }) {
  if (!count) {
    return `No qualifying live signals remain on ${day} after a corrected or deleted filing.`;
  }
  const lead = rows[0];
  const noun = count === 1 ? "signal" : "signals";
  const parts = [`${count} qualifying live ${noun} on ${day}.`, `${lead.title}: ${lead.detail}`];
  const amendsAccession = amends ?? prior?.amends_accession ?? null;
  if (amendsAccession) parts.push(`Amends ${amendsAccession}.`);
  return parts.join(" ");
}

/**
 * The stored, current, high-strength rows this ticker produced on `day`. Superseded and withdrawn
 * rows are history: counting them would double an amendment or resurrect a deletion.
 */
function candidates(db, ticker, day) {
  const rows = liveQualifyingSignals(db, ticker, [day, nextUtcDay(day)], ALERT_MIN_STRENGTH)
    .filter((row) => alertDayFor(row.observed_at) === day)
    .map((row) => ({
      ...row,
      source: "live",
      sector: row.issuer_sector ?? null,
      actor: row.actor_id
        ? {
          id: row.actor_id,
          status: row.actor_status ?? "resolved",
          committee: row.actor_committee ?? null,
          committees: row.actor_committee ? String(row.actor_committee).split(",") : []
        }
        : null
    }))
    .filter(alertEligible);

  // A trade and its late-disclosure sibling share an accession and one disclosure event, so the
  // sibling never counts beside the row it duplicates. Other rows of the same accession (a joint
  // filing, an amendment) are distinct transactions and stay.
  const primaryAccessions = new Set(
    rows.filter((row) => row.kind !== "late_disclosure" && row.accession).map((row) => row.accession)
  );
  return rows.filter((row) => row.kind !== "late_disclosure" || !primaryAccessions.has(row.accession));
}

/**
 * The one recount path both entry points share. `prior` is the standing (ticker, day) alert, or
 * null for a first alert. It never creates a second row, and a read alert stays read unless the
 * recount genuinely adds a new qualifying signal (`count` rises).
 *
 * A recount to zero clears everything that described the signal which has gone: level, title,
 * source link and signal pointer. Left behind, they would render an empty alert as still critical.
 */
function recount(db, { upper, day, at, amends, runId, prior, rows }) {
  if (!rows.length) {
    if (!prior) return null;
    updateAlert(db, prior.id, {
      body: bodyFor({ count: 0, day, rows, prior }),
      count: 0,
      level: "ambient",
      title: `${upper}: no qualifying signal remains`,
      signal_id: null,
      source_url: null,
      run_id: runId ?? prior.run_id
    });
    return prior.id;
  }

  const count = rows.length;
  const lead = rows[0];
  if (!prior) {
    return insertAlert(db, {
      ticker: upper,
      signal_id: lead.id,
      level: levelFor(lead.strength),
      title: `${upper}: ${lead.title}`,
      body: bodyFor({ count, day, rows, prior, amends }),
      created_at: at,
      day,
      count,
      source_url: lead.source_url,
      amends_accession: amends,
      run_id: runId
    });
  }

  updateAlert(db, prior.id, {
    signal_id: lead.id,
    level: levelFor(lead.strength),
    title: `${upper}: ${lead.title}`,
    body: bodyFor({ count, day, rows, prior, amends }),
    count,
    source_url: lead.source_url,
    amends_accession: amends ?? prior.amends_accession,
    run_id: runId ?? prior.run_id,
    read_at: count > prior.count ? null : prior.read_at
  });
  return prior.id;
}

/**
 * Record or recount the alert for one watched issuer and observed day.
 *
 * `runId` is the ingest run that stored the evidence, so an alert can always name how it was
 * produced even after a later recount.
 *
 * @returns {number|null} the alert id, or null when no signal qualifies and none exists yet
 */
export function recordWatchedAlert(db, { ticker, day, at, amends = null, runId = null }) {
  if (!ticker || !day) return null;
  const upper = String(ticker).toUpperCase();
  if (!isWatched(db, upper)) return null;
  const prior = alertForDay(db, upper, day);
  const rows = candidates(db, upper, day);
  if (!prior && !rows.length) return null;
  return recount(db, { upper, day, at, amends, runId, prior, rows });
}

/**
 * Record the alerts a successful store just made possible. The store seam reports the ticker and
 * ET day pairs its parsed rows (and any earlier peer a cluster rewrite raised) belong to; the
 * watched check and the (ticker, day) guard stay here, so both sources use one path.
 */
export function recordStoreAlerts(db, { alertDays = [], at, runId = null, amends = null }) {
  const seen = new Set();
  for (const entry of alertDays) {
    const ticker = entry?.ticker;
    const day = entry?.day;
    if (!ticker || !day) continue;
    const key = `${ticker}|${day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    recordWatchedAlert(db, { ticker, day, at, amends, runId });
  }
}

/** Recount every day a set of rows touches, after pricing or an identity resolution made them new. */
export function replayAlertsForSignals(db, rows, { at, runId = null }) {
  const days = new Map();
  for (const row of rows ?? []) {
    if (!row?.ticker || !row?.observed_at) continue;
    days.set(`${row.ticker}|${row.observed_at}`, { ticker: row.ticker, day: alertDayFor(row.observed_at) });
  }
  recordStoreAlerts(db, { alertDays: [...days.values()], at, runId });
}

/** A post-acceptance deletion withdrew an accession: recount its day, never add an alert. */
export function refreshWatchedAlert(db, { ticker, day, at, runId = null }) {
  if (!ticker || !day) return null;
  const upper = String(ticker).toUpperCase();
  const prior = alertForDay(db, upper, day);
  if (!prior) return null;
  return recount(db, { upper, day, at, amends: null, runId, prior, rows: candidates(db, upper, day) });
}

