// Calibration evidence: what the twelve-month backfill learned about each role, and the operator
// biases that qualify it. No cohort or pick row is created â€” the forward ledger stays empty.
//
// A hit is a backfilled P/S signal whose direction-signed issuer return over the horizon is
// positive, measured from the close of the first trading day after disclosure (the ledger's entry
// rule) on raw closes with a split-adjusted exit. A signal with no entry or exit bar stays pending
// and is excluded rather than guessed. The report pairs each role's empirical rate with its
// ADR-0007 prior and the shrunk posterior, and says how thin the evidence is.

import { AIX2, CALIBRATION_HORIZON_TRADING_DAYS } from "./config.js";
import {
  calibrationCoverage,
  calibrationEvidence,
  calibrationSignals,
  clearCalibrationEvidence,
  closeAfterTradingDays,
  getMetaValue,
  latestBackfillRun,
  setMetaValue,
  splitFactor,
  upsertCalibrationEvidence
} from "./repo.js";
import { directionSign, posteriorAlpha, priorForRole, roleKey, round } from "./scoring.js";

export const CALIBRATION_ROLES = [...Object.keys(AIX2.rolePriors), "other"];
export const CALIBRATION_USABLE_N = AIX2.alphaUsableCohorts;

export const OPERATOR_BIASES = [
  "Survivorship: the universe is today's resolved snapshot plus watchlist. Names that left before it was resolved are absent; delisted names still in `universe` are included, but their price series stop, so late-window returns are measured on short or missing history.",
  "Amendment bias: EDGAR serves the current document set. A 4/A supersedes its original, so a restated row counts once and a withdrawn row counts zero; a correction accepted after the run is only seen if that accession is fetched again. House PTRs carry no original Filing ID, so an amendment is matched on filer, asset, trade date and direction and a wholly rewritten row can miss.",
  "Schema drift: filings before the 2023 schema carry no aff10b5One, so historical plan exits are undercounted and old sales read slightly stronger than they were.",
  "House identity and scans: a historical PTR whose printed filer no longer matches the current member list stores on an unresolved actor and stays out of AIX until promoted; a historical scan is needs_ocr and contributes no rows. Both are counted gaps, never silent drops.",
  "Price provider: Yahoo serves at most one year per chart request, so historical windows are requested as explicit period chunks; bars older than the cache are only as complete as the provider's history.",
  "No ledger: calibration creates no cohorts and no picks. Role evidence here informs priors and half-lives; it is not a forward ledger result."
];

/** Strings for the operator notes, with the run's coverage when there is one. */
export function calibrationNotes(calibration) {
  const notes = [...OPERATOR_BIASES];
  if (calibration) {
    notes.push(
      `Evaluated: ${calibration.evaluated} calibration signal(s) with a closed ${calibration.horizonDays}-trading-day horizon; ` +
      `${calibration.pending} stayed pending without an entry or exit bar.`
    );
  }
  return notes;
}

/**
 * Recompute calibration evidence from all backfilled rows inside the window.
 *
 * Evaluation is global and idempotent: a resumed or repeated run replaces the evidence table
 * instead of adding to it, so a partial history never inflates a role's sample.
 */
export function computeCalibration(db, {
  at, window, runId = null, horizonDays = CALIBRATION_HORIZON_TRADING_DAYS
} = {}) {
  const buckets = new Map(CALIBRATION_ROLES.map((role) => [role, { n: 0, hits: 0 }]));
  let evaluated = 0;
  let pending = 0;

  for (const row of calibrationSignals(db, { since: window?.from })) {
    // Entry is the next close, as for a ledger cohort; a transaction on a weekend or holiday still
    // resolves, and an open horizon stays pending.
    const entry = closeAfterTradingDays(db, row.ticker, row.informed_at, 1);
    const exit = entry == null ? null : closeAfterTradingDays(db, row.ticker, entry.d, horizonDays);
    if (entry == null || entry.close === 0 || !exit) { pending += 1; continue; }

    const role = roleKey(row.actor_role ?? row.actor_role_now ?? "other");
    const bucket = buckets.get(role) ?? buckets.get("other");
    const factor = splitFactor(db, row.ticker, entry.d, exit.d);
    const issuerReturn = (exit.close * factor - entry.close) / entry.close;
    bucket.n += 1;
    if (directionSign(row.direction) * issuerReturn > 0) bucket.hits += 1;
    evaluated += 1;
  }

  clearCalibrationEvidence(db);
  for (const [role, bucket] of buckets) {
    upsertCalibrationEvidence(db, { role, horizonDays, n: bucket.n, hits: bucket.hits, at, runId });
  }
  setMetaValue(db, "calibration_computed_at", at);
  if (window) {
    setMetaValue(db, "calibration_window_from", window.from);
    setMetaValue(db, "calibration_window_to", window.to);
  }
  setMetaValue(db, "calibration_evaluated", evaluated);
  setMetaValue(db, "calibration_pending", pending);

  return {
    evaluated,
    pending,
    horizonDays,
    roles: CALIBRATION_ROLES.map((role) => ({ role, ...buckets.get(role) }))
  };
}

/**
 * The inspectable pre-go-live read: per-role evidence against the ADR-0007 prior and the shrunk
 * posterior, plus the last completed backfill and the biases that qualify the numbers.
 */
export function calibrationReport(db, { at = new Date().toISOString() } = {}) {
  const evidence = new Map(calibrationEvidence(db).map((row) => [row.role, row]));
  const items = CALIBRATION_ROLES.map((role) => {
    const row = evidence.get(role) ?? { n: 0, hits: 0 };
    const posterior = posteriorAlpha({ role, cohorts: row.n, hits: row.hits });
    return {
      role,
      prior: priorForRole(role),
      n: row.n,
      hits: row.hits,
      empirical: row.n ? round(row.hits / row.n, 4) : null,
      posterior: posterior.alpha,
      usable: row.n >= CALIBRATION_USABLE_N
    };
  });

  const last = latestBackfillRun(db);
  const backfill = last && !last.dry_run ? {
    run_id: last.id,
    status: last.status,
    started_at: last.started_at,
    finished_at: last.finished_at,
    window_from: last.window_from,
    window_to: last.window_to,
    issuers_total: last.issuers_total,
    issuers_done: last.issuers_done,
    evaluated: last.evaluated,
    pending: last.pending
  } : null;

  const coverage = calibrationCoverage(db);
  const evaluated = Number(getMetaValue(db, "calibration_evaluated") ?? last?.evaluated ?? 0);
  const pending = Number(getMetaValue(db, "calibration_pending") ?? last?.pending ?? 0);
  return {
    generated_at: at,
    computed_at: getMetaValue(db, "calibration_computed_at"),
    horizon_days: CALIBRATION_HORIZON_TRADING_DAYS,
    usable_from: CALIBRATION_USABLE_N,
    backfill,
    coverage: {
      ...coverage,
      issuers_total: last?.issuers_total ?? 0,
      issuers_done: last?.issuers_done ?? 0,
      evaluated,
      pending
    },
    items,
    operator_notes: calibrationNotes(null)
  };
}
