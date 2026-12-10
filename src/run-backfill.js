// The calibration backfill job: twelve months of Form 4 history, manual, resumable, no ledger.
//
// `runBackfill(db, { transport, now })` is the seam the backfill suite drives. It walks each
// resolved universe issuer's submissions history pages newest first, stops at the window floor,
// fetches and stores filings at the transport's polite pace, and prices the dates it stores with
// explicit chart windows (Yahoo cannot serve a `range` older than a year). Progress is per issuer
// and per completed page, so a killed run resumes rather than restarting; a completed issuer is
// skipped unless `restart` is set. It never creates ledger picks or cohorts: the ledger is the
// nightly job's business, and go-live must start from an empty forward record.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BACKFILL_MONTHS,
  BACKFILL_NOTES_PATH,
  BACKFILL_STALE_RUN_MINUTES,
  CALIBRATION_HORIZON_TRADING_DAYS,
  RAW_DIR
} from "./config.js";
import { transaction } from "./db.js";
import { backfillPages, backfillWindow, selectBackfillFilings } from "./backfill.js";
import { computeCalibration, calibrationNotes } from "./calibration.js";
import { writeBackfillNotes } from "./backfill-notes.js";
import { ensurePriceHistory } from "./prices.js";
import { recordDeletedFiling, storeFiling } from "./filings.js";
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
const tolerated = (status) => status === 403 || status === 404;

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
    rejects: 0,
    deletions: 0,
    priced: 0,
    unpriced: 0,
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
 *          getDailyBars:Function}, now?: Date, dryRun?: boolean, restart?: boolean,
 *          months?: number, limit?: number, trigger?: string, rawDir?: string|null,
 *          notesPath?: string|null, log?: Function, staleMinutes?: number}} options
 */
export async function runBackfill(db, {
  transport,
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
      at: new Date().toISOString(),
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
  report.issuers_total = universe.length;
  if (!universe.length) return skip("The universe is empty; run pnpm universe before the backfill.");

  for (const issuer of universe) {
    const progress = backfillProgress(db, issuer.cik);
    if (progress?.finished_at) { report.issuers_done += 1; continue; }

    let submissions;
    try {
      submissions = await transport.submissions(issuer.cik);
    } catch (err) {
      report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: err.message });
      continue;
    }

    const pages = backfillPages(submissions, window);
    const startIndex = Math.min(progress?.pages_done ?? 0, pages.length);
    const seen = new Set();
    const groups = [];

    for (let index = startIndex; index < pages.length; index++) {
      let body;
      try {
        body = pages[index].kind === "recent" ? submissions : await transport.submissionsPage(issuer.cik, pages[index].name);
      } catch (err) {
        groups.push({ index, selected: [], error: err.message });
        break;
      }
      groups.push({ index, ...selectBackfillFilings(body, { window, seen }) });
    }

    if (dryRun) {
      for (const group of groups) {
        if (group.error) report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: group.error });
        report.filings_seen += group.selected.length;
        for (const candidate of group.selected) {
          report.would_fetch.push({
            cik: issuer.cik, ticker: issuer.ticker, accession: candidate.accession,
            form: candidate.form, accepted_at: candidate.acceptedAt
          });
        }
      }
      report.issuers_done += 1;
      continue;
    }

    startBackfillIssuer(db, issuer.cik, at);

    const candidates = groups.flatMap((group) => group.selected);
    if (candidates.length) {
      const dates = candidates.map((candidate) => candidate.reportDate).sort();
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

    let aborted = false;
    for (const group of groups) {
      if (group.error) {
        report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: group.error });
        aborted = true;
        break;
      }

      let fetched = 0;
      let stored = 0;
      let rejects = 0;
      let deletions = 0;

      for (const candidate of group.selected) {
        report.filings_seen += 1;

        let document;
        try {
          document = await transport.fetchAccession(issuer.cik, candidate.accession);
        } catch (err) {
          if (!tolerated(err.status)) {
            report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: err.message });
            aborted = true;
            break;
          }
          // A withdrawn accession is expected on a replay: keep the evidence, leave the index.
          transaction(db, () => recordDeletedFiling(db, {
            accession: candidate.accession, cik: issuer.cik, ticker: issuer.ticker,
            formType: candidate.form, filedAt: candidate.acceptedAt, fetchedAt: at, status: err.status
          }));
          deletions += 1;
          report.deletions += 1;
          continue;
        }

        let rawPath = null;
        if (rawDir) {
          mkdirSync(rawDir, { recursive: true });
          rawPath = join(rawDir, `${candidate.accession.replace(/[^0-9A-Za-z-]/g, "")}.xml`);
          writeFileSync(rawPath, document.xml ?? "");
        }

        let outcome;
        try {
          outcome = transaction(db, () => storeFiling(db, {
            accession: candidate.accession, cik: issuer.cik, ticker: issuer.ticker,
            formType: candidate.form, filedAt: candidate.acceptedAt, fetchedAt: at,
            rawXml: document.xml, rawPath,
            sourceUrl: document.url ?? null, rawDocumentName: document.name,
            calibration: true, calibrationRun: runId
          }));
        } catch (err) {
          report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: err.message });
          aborted = true;
          break;
        }

        fetched += 1;
        stored += outcome.row_keys.length;
        if (outcome.state === "rejected") rejects += 1;
        const prices = accessionPriceCounts(db, candidate.accession);
        report.priced += prices.priced;
        report.unpriced += prices.unpriced;
      }

      if (aborted) break;
      report.filings_fetched += fetched;
      report.signals_stored += stored;
      report.rejects += rejects;
      transaction(db, () => advanceBackfillPage(db, issuer.cik, {
        at, seen: group.selected.length, fetched, stored, rejects, deletions
      }));
      log(`${issuer.ticker}: page ${group.index + 1}/${pages.length} done (${fetched} fetched, ${stored} stored).`);
    }

    if (aborted) continue;
    finishBackfillIssuer(db, issuer.cik, at);
    report.issuers_done += 1;
    log(`${issuer.ticker}: backfill complete.`);
  }

  let calibration = null;
  if (!dryRun) {
    try {
      calibration = computeCalibration(db, {
        at: new Date().toISOString(), window, runId, horizonDays: CALIBRATION_HORIZON_TRADING_DAYS
      });
      report.evaluated = calibration.evaluated;
      report.pending = calibration.pending;
    } catch (err) {
      report.errors.push({ cik: null, ticker: null, message: `Calibration failed: ${err.message}` });
    }
    if (notesPath) {
      try {
        writeBackfillNotes(notesPath, {
          at: new Date().toISOString(), window, report,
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
