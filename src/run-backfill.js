// The calibration backfill job: twelve months of Form 4 and House PTR history, manual, resumable,
// no ledger.
//
// `runBackfill(db, { transport, now })` is the seam the backfill suite drives. Each source walks its
// own history through the same intake seam — EDGAR submissions pages per issuer, or House annual
// index pages per year — stops at the window floor, fetches and stores documents at the transport's
// polite pace, and prices the dates it stores with explicit chart windows (Yahoo cannot serve a
// `range` older than a year; the House source does this through its pre-store `price` hook).
// Progress is per issuer and per completed page, so a killed run resumes rather than restarting; a
// completed unit is skipped unless `restart` is set. It never creates ledger picks or cohorts: the
// ledger is the nightly job's business, and go-live must start from an empty forward record.

import { existsSync } from "node:fs";
import {
  BACKFILL_MONTHS,
  BACKFILL_NOTES_PATH,
  BACKFILL_STALE_RUN_MINUTES,
  CALIBRATION_HORIZON_TRADING_DAYS,
  RAW_DIR
} from "./config.js";
import { transaction } from "./db.js";
import { backfillWindow } from "./backfill.js";
import { computeCalibration, calibrationNotes } from "./calibration.js";
import { writeBackfillNotes } from "./backfill-notes.js";
import { ensurePriceHistory } from "./prices.js";
import { intakeCandidate } from "./intake.js";
import { countOutcome } from "./outcome.js";
import { listSources } from "./sources/index.js";
import { validateSource } from "./sources/contract.js";
import {
  accessionPriceCounts,
  advanceBackfillPage,
  backfillProgress,
  backfillUniverse,
  dataMeta,
  finishBackfillIssuer,
  finishBackfillRun,
  inboxRow,
  latestBackfillRun,
  resetBackfillProgress,
  startBackfillIssuer,
  startBackfillRun
} from "./repo.js";

const DAY_MS = 86_400_000;

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

function reportBase(runId, window, dryRun) {
  return {
    run_id: runId,
    status: "ok",
    dry_run: Boolean(dryRun),
    skipped_reason: null,
    window,
    issuers_total: 0,
    issuers_done: 0,
    filings_seen: 0,
    filings_fetched: 0,
    signals_stored: 0,
    needs_ocr: 0,
    rejects: 0,
    deletions: 0,
    priced: 0,
    unpriced: 0,
    unpriced_expectations: [],
    evaluated: 0,
    pending: 0,
    would_fetch: [],
    priors_refetched: 0,
    cycles_skipped: 0,
    errors: [],
    price_errors: []
  };
}

/**
 * Whether a candidate's prior raw is still readable. A prior is a comparison denominator: a parsed
 * inbox row with an unpruned, existing raw file. A cycle can also carry a prior that was never
 * fetched (the first cycle of a backfill, or one whose predecessor failed), so the state is an
 * expected condition, not a bug.
 */
function priorRawState(db, sourceId, accession) {
  const row = inboxRow(db, accession, sourceId);
  if (!row) return { ready: false, reason: "no retained prior cycle" };
  if (row.state !== "parsed") return { ready: false, reason: `the prior cycle is ${row.state}` };
  if (row.raw_pruned_at) return { ready: false, reason: "the prior raw file was pruned" };
  if (!row.raw_path) return { ready: false, reason: "the prior cycle has no raw path" };
  if (!existsSync(row.raw_path)) return { ready: false, reason: "the prior raw file is missing" };
  return { ready: true, reason: null };
}

/**
 * Make a candidate's prior readable during a backfill. Retention deletes raw bytes after ninety
 * days, and a twelve-month walk can outlive that, so a pruned prior is fetched again before the
 * cycle's store. A prior that still cannot be read is returned as a reason; the cycle is skipped
 * with it rather than stored against the wrong denominator.
 */
async function ensureBackfillPrior(db, source, transport, prices, at, rawDir, runId, prior) {
  const sourceId = source.descriptor.id;
  const before = priorRawState(db, sourceId, prior.external_id);
  if (before.ready) return { ok: true, refetched: false, result: null };

  let result;
  try {
    result = await intakeCandidate({
      db, source, transport, prices, at, rawDir, runId, refetchKnown: true,
      calibration: true, calibrationRun: runId, alerts: false
    }, prior);
  } catch (err) {
    return { ok: false, refetched: true, result: null, reason: `${before.reason}; refetch failed: ${err.message}` };
  }

  const after = priorRawState(db, sourceId, prior.external_id);
  if (after.ready) return { ok: true, refetched: true, result };
  const failure = result.outcome === "error"
    ? `refetch failed: ${result.error?.message ?? "unknown error"}`
    : `refetch returned ${result.outcome}`;
  return { ok: false, refetched: true, result, reason: `${before.reason}; ${failure}` };
}

/**
 * Run one calibration backfill.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{transport: {submissions:Function, submissionsPage:Function, fetchAccession:Function,
 *          getDailyBars:Function}, sources?: object[], now?: Date, dryRun?: boolean, restart?: boolean,
 *          months?: number, limit?: number, trigger?: string, rawDir?: string|null,
 *          notesPath?: string|null, log?: Function, staleMinutes?: number}} options
 */
export async function runBackfill(db, {
  transport,
  transports = {},
  prices = null,
  sources = listSources(),
  now = new Date(),
  dryRun = false,
  restart = false,
  months = BACKFILL_MONTHS,
  limit = null,
  trigger = "manual",
  rawDir = RAW_DIR,
  notesPath = BACKFILL_NOTES_PATH,
  log = () => {},
  staleMinutes = BACKFILL_STALE_RUN_MINUTES
} = {}) {
  if (!transport) throw new Error("runBackfill needs a transport.");
  if (dataMeta(db).demo) {
    return {
      ...reportBase(0, backfillWindow(now, { months }), dryRun),
      status: "skipped",
      skipped_reason: "The backfill is a live-desk job; this is the demo database."
    };
  }

  const at = now.toISOString();
  const running = latestBackfillRun(db, ["running"]);
  if (running && now.getTime() - Date.parse(running.started_at) <= staleMinutes * 60_000) {
    log(`A backfill has been running since ${running.started_at}; nothing to do.`);
    return {
      ...reportBase(running.id, { from: running.window_from, to: running.window_to }, dryRun),
      status: "skipped",
      skipped_reason: "A backfill is already running."
    };
  }

  if (restart && !dryRun) resetBackfillProgress(db);

  const window = backfillWindow(now, { months });
  const runId = startBackfillRun(db, { at, window, dryRun, trigger });
  const report = reportBase(runId, window, dryRun);

  const finish = (status, extra = {}) => {
    finishBackfillRun(db, runId, {
      at: at,
      status,
      issuersTotal: report.issuers_total,
      issuersDone: report.issuers_done,
      seen: report.filings_seen,
      fetched: report.filings_fetched,
      stored: report.signals_stored,
      rejects: report.rejects,
      deletions: report.deletions,
      priced: report.priced,
      unpriced: report.unpriced,
      evaluated: report.evaluated,
      pending: report.pending,
      error: extra.error ?? null
    });
    report.status = status;
    return report;
  };

  const skip = (reason) => {
    log(reason);
    report.skipped_reason = reason;
    return finish("skipped", { error: reason });
  };

  const all = backfillUniverse(db);
  const universe = Number.isFinite(limit) && limit > 0 ? all.slice(0, limit) : all;
  if (!universe.length) return skip("The universe is empty; run pnpm universe before the backfill.");

  // Each source walks its own plan; the job keeps page progress and pricing, the source keeps
  // discovery and the cursor shape (which need not be a CIK).
  for (const registered of sources) {
    let source;
    try {
      source = validateSource(registered);
    } catch (err) {
      report.errors.push({ cik: null, ticker: null, message: err.message });
      continue;
    }
    const sourceId = source.descriptor.id;
    const sourceTransport = transports[sourceId] ?? transport;
    const priceTransport = prices ?? sourceTransport;

    let plan;
    try {
      plan = await source.discover({
        db,
        transport: sourceTransport,
        members: universe,
        progressFor: (subject) => backfillProgress(db, subject, sourceId),
        window,
        now,
        mode: "backfill"
      });
    } catch (err) {
      // A source-wide discovery failure (member list, first index) leaves every progress row as it
      // was, so the next run retries from the same page rather than skipping a source.
      report.errors.push({ cik: sourceId, ticker: null, message: err.message });
      continue;
    }

    const planned = Number.isFinite(limit) && limit > 0 ? plan.subjects.slice(0, limit) : plan.subjects;
    report.issuers_total += planned.length;

    for (const subject of planned) {
      const issuer = subject.issuer ?? { cik: subject.subject, ticker: subject.subject, name: subject.subject };
      const progressKey = subject.subject;
      if (subject.finished) { report.issuers_done += 1; continue; }
      if (subject.error) {
        report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: subject.error.message });
        continue;
      }

      if (dryRun) {
        for (const group of subject.groups) {
          if (group.error) report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: group.error.message });
          report.filings_seen += group.candidates.length;
          for (const candidate of group.candidates) {
            const result = await intakeCandidate({
              db, source, transport: sourceTransport, prices: priceTransport, at, runId, dryRun: true, refetchKnown: true
            }, candidate);
            if (result.outcome !== "dry") continue;
            report.would_fetch.push({
              cik: candidate.issuer?.cik ?? null, ticker: candidate.issuer?.ticker ?? null,
              accession: candidate.external_id, form: candidate.form ?? null, accepted_at: candidate.accepted_at ?? null
            });
          }
        }
        report.issuers_done += 1;
        continue;
      }

      startBackfillIssuer(db, progressKey, at, sourceId);

      const candidates = subject.groups.flatMap((group) => group.candidates);
      if (candidates.length && typeof source.price !== "function" && issuer.ticker) {
        const dates = candidates.map((candidate) => candidate.report_date).filter(Boolean).sort();
        if (dates.length) {
          const from = addDays(dates[0], -10);
          const cap = at.slice(0, 10);
          const wanted = addDays(dates.at(-1), 40) > cap ? cap : addDays(dates.at(-1), 40);
          try {
            const priced = await ensurePriceHistory(db, issuer.ticker, { from, to: wanted, transport, now });
            if (!priced.ok) report.price_errors.push({ ticker: issuer.ticker, failed: priced.failed, from, to: wanted });
          } catch (err) {
            report.price_errors.push({ ticker: issuer.ticker, message: err.message, from, to: wanted });
          }
        }
      }

      let aborted = false;
      for (const group of subject.groups) {
        if (group.error) {
          report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: group.error.message });
          aborted = true;
          break;
        }

        let fetched = 0;
        let stored = 0;
        let rejects = 0;
        let deletions = 0;

        for (const candidate of group.candidates) {
          // A source may declare the comparison a candidate needs. Make that prior readable first;
          // if it cannot be, skip this cycle with a reason and keep walking rather than storing a
          // print against an older denominator or aborting the run.
          if (candidate.prior && !candidate.prior_only) {
            const ensured = await ensureBackfillPrior(
              db, source, sourceTransport, priceTransport, at, rawDir, runId, candidate.prior
            );
            if (ensured.refetched) report.priors_refetched += 1;
            if (ensured.result) countOutcome(report, ensured.result);
            if (!ensured.ok) {
              report.cycles_skipped += 1;
              report.errors.push({
                cik: issuer.cik,
                ticker: issuer.ticker,
                message: `Prior cycle ${candidate.prior.external_id} for ${candidate.external_id} is unavailable (${ensured.reason}); the cycle was skipped.`
              });
              aborted = true;
              continue;
            }
          }

          report.filings_seen += 1;

          // Intake owns the fetch, the raw hash and path, the store-or-deletion and the run
          // attribution. It also restores the document-URL fallback the backfill lacked.
          const result = await intakeCandidate({
            db, source, transport: sourceTransport, prices: priceTransport, at, rawDir, runId, refetchKnown: true,
            calibration: true, calibrationRun: runId, alerts: false
          }, candidate);
          const entry = countOutcome(report, result);
          for (const error of result.price_errors ?? []) {
            report.price_errors.push({ ticker: error.ticker ?? null, message: error.message, accession: candidate.external_id });
          }
          for (const expectation of result.unpriced ?? []) {
            report.unpriced_expectations.push({ ...expectation, accession: candidate.external_id });
          }

          if (entry.kind === "error" || entry.kind === "throttled") {
            report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: result.error.message });
            aborted = true;
            break;
          }
          if (entry.fetched) fetched += 1;
          if (entry.rejects) rejects += 1;
          if (entry.deletions) deletions += 1;
          if (entry.kind === "skipped") continue;
          stored += entry.rows ? (result.row_keys?.length ?? 0) : 0;
          const counts = accessionPriceCounts(db, candidate.external_id);
          report.priced += counts.priced;
          report.unpriced += counts.unpriced;
        }

        if (aborted) break;
        transaction(db, () => advanceBackfillPage(db, progressKey, {
          at, seen: group.candidates.length, fetched, stored, rejects, deletions
        }, sourceId));
        log(`${issuer.ticker}: page ${group.pageIndex + 1}/${group.pagesTotal} done (${fetched} fetched, ${stored} stored).`);
      }

      if (aborted) continue;
      report.issuers_done += 1;
      finishBackfillIssuer(db, progressKey, at, sourceId);
      log(`${issuer.ticker}: backfill complete.`);
    }

    for (const extra of plan.extra ?? []) {
      for (const candidate of extra.candidates ?? []) {
        const result = await intakeCandidate({
          db, source, transport: sourceTransport, prices: priceTransport, at, runId, dryRun, refetchKnown: true,
          calibration: !dryRun, calibrationRun: dryRun ? null : runId, alerts: false
        }, candidate);
        const entry = countOutcome(report, result);
        if (entry.kind === "dry") {
          report.would_fetch.push({
            cik: candidate.issuer?.cik ?? null, ticker: candidate.issuer?.ticker ?? null,
            accession: candidate.external_id, form: candidate.form ?? null, accepted_at: candidate.accepted_at ?? null
          });
        }
      }
    }
  }

  let calibration = null;
  if (!dryRun) {
    try {
      calibration = computeCalibration(db, {
        at: at, window, runId, horizonDays: CALIBRATION_HORIZON_TRADING_DAYS
      });
      report.evaluated = calibration.evaluated;
      report.pending = calibration.pending;
    } catch (err) {
      report.errors.push({ cik: null, ticker: null, message: `Calibration failed: ${err.message}` });
    }
    if (notesPath) {
      try {
        writeBackfillNotes(notesPath, {
          at: at, window, report,
          calibrationNotes: calibrationNotes(calibration)
        });
      } catch (err) {
        report.errors.push({ cik: null, ticker: null, message: `Operator notes failed: ${err.message}` });
      }
    }
  }

  const performed = report.issuers_done || report.filings_seen;
  const status = report.errors.length ? (performed ? "partial" : "failed") : "ok";
  const errorText = report.errors.length
    ? report.errors.map((e) => `${e.ticker ?? "run"}: ${e.message}`).join("; ").slice(0, 2000)
    : null;
  log(
    dryRun
      ? `Dry run: ${report.would_fetch.length} filing(s) would be fetched across ${report.issuers_total} issuer(s).`
      : `Backfill ${status}: ${report.issuers_done}/${report.issuers_total} issuer(s), ` +
        `${report.filings_fetched} fetched, ${report.signals_stored} calibration signal(s) stored, ` +
        `${report.rejects} rejected, ${report.deletions} deletion(s), ` +
        `${report.priors_refetched} prior(s) re-fetched, ${report.cycles_skipped} cycle(s) skipped.`
  );
  return finish(status, { error: errorText });
}

