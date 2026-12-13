// The calibration backfill job: twelve months of Form 4 and House PTR history, manual, resumable,
// no ledger.
//
// `runBackfill(db, { transport, now })` is the seam the backfill suite drives. Each source walks its
// own history through the same intake seam â€” EDGAR submissions pages per issuer, or House annual
// index pages per year â€” stops at the window floor, fetches and stores documents at the transport's
// polite pace, and prices the dates it stores with explicit chart windows (Yahoo cannot serve a
// `range` older than a year; the House source does this through its pre-store `price` hook).
// Progress is per issuer and per completed page, so a killed run resumes rather than restarting; a
// completed unit is skipped unless `restart` is set. It never creates ledger picks or cohorts: the
// ledger is the nightly job's business, and go-live must start from an empty forward record.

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
    errors: [],
    price_errors: []
  };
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
          report.filings_seen += 1;

          // Intake owns the fetch, the raw hash and path, the store-or-deletion and the run
          // attribution. It also restores the document-URL fallback the backfill lacked.
          const result = await intakeCandidate({
            db, source, transport: sourceTransport, prices: priceTransport, at, rawDir, runId, refetchKnown: true,
            calibration: true, calibrationRun: runId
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
          calibration: !dryRun, calibrationRun: dryRun ? null : runId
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
        `${report.rejects} rejected, ${report.deletions} deletion(s).`
  );
  return finish(status, { error: errorText });
}

