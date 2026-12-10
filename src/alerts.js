// Watchlist alert generation. Ingest calls this inside the store transaction, after supersession
// and derived strength have landed, so the row it counts is the row the index will keep.
//
// The rule is append-only with a (ticker, day) uniqueness guard: a day gets one alert row, never a
// second, and later qualifying signals only recount the body from stored rows. A tolerated deletion
// refreshes an existing alert; it never creates one.

import { ALERT_CRITICAL_STRENGTH, ALERT_MIN_STRENGTH } from "./config.js";
import { etDate } from "./market-calendar.js";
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
  return liveQualifyingSignals(db, ticker, [day, nextUtcDay(day)], ALERT_MIN_STRENGTH)
    .filter((row) => alertDayFor(row.observed_at) === day);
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

/** A post-acceptance deletion withdrew an accession: recount its day, never add an alert. */
export function refreshWatchedAlert(db, { ticker, day, at, runId = null }) {
  if (!ticker || !day) return null;
  const upper = String(ticker).toUpperCase();
  const prior = alertForDay(db, upper, day);
  if (!prior) return null;
  return recount(db, { upper, day, at, amends: null, runId, prior, rows: candidates(db, upper, day) });
}

