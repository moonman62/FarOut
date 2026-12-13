// The nightly ingest job: cheap exit, bounded discovery, one store per accession, run record.
//
// `runDaily(db, { transport, now })` is the one seam the job suite drives. It is single-flight,
// exits before any transport call on a weekend or exchange holiday, advances a per-issuer cursor
// only after a filing is stored or rejected, and never wraps the whole run in one transaction —
// the intake seam owns the store and its deletion, the caller advances the cursor after the outcome.

import {
  INGEST_RESUME_COMMAND,
  INGEST_STALE_RUN_MINUTES,
  RAW_DIR,
  SEC_THROTTLE_COOLDOWN_MINUTES
} from "./config.js";
import { transaction } from "./db.js";
import { intakeCandidate } from "./intake.js";
import { countOutcome } from "./outcome.js";
import { listSources } from "./sources/index.js";
import { validateSource } from "./sources/contract.js";
import { runLedgerDay } from "./ledger-run.js";
import { etDate, marketClosedReason } from "./market-calendar.js";
import { priceLedgerDay, priceSignalsFromCache } from "./prices.js";
import { replayAlertsForSignals } from "./alerts.js";
import { pruneRawXml } from "./retention.js";
import {
  advanceSourceCursor,
  clearMetaValue,
  dataMeta,
  finishIngestRun,
  getMetaValue,
  ingestUniverse,
  latestIngestRun,
  setMetaValue,
  sourceCursor,
  startIngestRun
} from "./repo.js";

function reportBase(runId, dryRun) {
  return {
    run_id: runId,
    status: "ok",
    dry_run: Boolean(dryRun),
    skipped_reason: null,
    issuers_polled: 0,
    filings_fetched: 0,
    fetch_planned: 0,
    signals_stored: 0,
    needs_ocr: 0,
    rejects: 0,
    deletions: 0,
    pruned_raw: 0,
    throttled: false,
    throttle_until: null,
    resume_command: null,
    retention_error: null,
    stages: {},
    sources: {},
    would_fetch: [],
    errors: []
  };
}

/**
 * Run one discovery pass.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{transport: {submissions:Function, fetchAccession:Function, companyIndex?:Function,
 *          dailyIndexJson?:Function}, transports?: Record<string, object>, sources?: object[],
 *          now?: Date, dryRun?: boolean, trigger?: string, rawDir?: string|null, log?: Function,
 *          staleMinutes?: number, resume?: boolean, prune?: Function}} options
 */
export async function runDaily(db, {
  transport,
  transports = {},
  sources = listSources(),
  only = null,
  prices = null,
  now = new Date(),
  dryRun = false,
  trigger = "manual",
  rawDir = RAW_DIR,
  log = () => {},
  staleMinutes = INGEST_STALE_RUN_MINUTES,
  resume = false,
  prune = pruneRawXml
} = {}) {
  if (!transport) throw new Error("runDaily needs a transport.");

  const at = now.toISOString();
  const running = latestIngestRun(db);
  if (running?.status === "running" && now.getTime() - Date.parse(running.started_at) <= staleMinutes * 60_000) {
    log(`Ingest already running since ${running.started_at}; nothing to do.`);
    return { ...reportBase(running.id, dryRun), status: "skipped", skipped_reason: "An ingest run is already running." };
  }

  // A persistent throttle puts the schedule on a cooldown. A scheduled night inside it exits
  // before any network call; `pnpm ingest:resume` clears it and resumes now.
  const cooldown = getMetaValue(db, "ingest_throttle_until");
  if (resume) {
    clearMetaValue(db, "ingest_throttle_until");
  } else if (cooldown && Date.parse(cooldown) > now.getTime()) {
    const report = {
      ...reportBase(null, dryRun),
      status: "skipped",
      throttled: true,
      throttle_until: cooldown,
      resume_command: INGEST_RESUME_COMMAND
    };
    report.skipped_reason =
      `Throttled by EDGAR until ${cooldown}. Wait for the cooldown, or resume now: ${INGEST_RESUME_COMMAND}`;
    log(report.skipped_reason);
    return report;
  }

  const runId = startIngestRun(db, { at, trigger, dryRun });
  const report = reportBase(runId, dryRun);

  const finish = (status, extra = {}) => {
    finishIngestRun(db, runId, {
      at,
      status,
      issuersPolled: extra.issuersPolled ?? 0,
      fetched: extra.fetched ?? 0,
      stored: extra.stored ?? 0,
      rejects: extra.rejects ?? 0,
      error: extra.error ?? null,
      // Stage timings are kept on the run so the status payload can show a slow or failed stage.
      stages: report.stages
    });
    // Every payload's `as_of` dates the prices and scores the run left behind. Only a clean `ok`
    // night that actually produced usable prices and scores moves it: skips, dry runs, partials
    // and failures leave the previous truthful stamp in place.
    if (!dryRun && status === "ok" && extra.asOf) setMetaValue(db, "as_of", at);
    report.status = status;
    return report;
  };

  /**
   * Run one bounded stage: record its status and duration, and capture its failure on the run.
   * `capture: false` leaves the error to the caller (retention is recorded separately).
   * @returns {Promise<{ok:boolean, value?:any, error?:Error}>}
   */
  const stage = async (name, fn, { capture = true } = {}) => {
    const started = Date.now();
    report.stages[name] = { stage: name, status: "running" };
    try {
      const value = await fn();
      report.stages[name] = { stage: name, status: "ok", elapsed_ms: Date.now() - started };
      return { ok: true, value };
    } catch (err) {
      report.stages[name] = { stage: name, status: "failed", elapsed_ms: Date.now() - started };
      if (capture) report.errors.push({ stage: name, message: err.message });
      return { ok: false, error: err };
    }
  };

  const skip = (reason) => {
    log(reason);
    report.skipped_reason = reason;
    return finish("skipped", { error: reason });
  };

  /** Stop the discovery pass and arm the cooldown that the next scheduled run obeys. */
  const markThrottled = () => {
    if (report.throttled) return;
    const until = new Date(now.getTime() + SEC_THROTTLE_COOLDOWN_MINUTES * 60_000).toISOString();
    report.throttled = true;
    report.throttle_until = until;
    report.resume_command = INGEST_RESUME_COMMAND;
    setMetaValue(db, "ingest_throttle_until", until);
  };

  // Named sources mean the operator asked for those and those only, so the universe and the market
  // calendar stop being gatekeepers: an exchange report can be read at a weekend, an EDGAR poll cannot.
  const scoped = Array.isArray(only) && only.length > 0;
  const selected = scoped ? sources.filter((source) => only.includes(source.descriptor.id)) : sources;
  const universe = ingestUniverse(db);
  if (!universe.length && !scoped) {
    return skip("The universe is empty; run pnpm universe before the first ingest.");
  }

  const closed = scoped ? null : marketClosedReason(now);
  if (closed) return skip(`Market closed. ${closed.message} Nothing was fetched.`);

  /**
   * Fetch, store and cursor one candidate through the intake seam. The outcome is the only source
   * of classification; the caller owns the cursor and the dry-run list. `throttled` stops
   * discovery, `error` stops the subject, everything else continues.
   */
  const ingestCandidate = async (source, candidate, stageName = "issuer") => {
    const result = await intakeCandidate({
      db, source, transport: transports[source.descriptor.id] ?? transport, prices, at, rawDir, runId, dryRun
    }, candidate);
    const entry = { ...countOutcome(report, result), result };
    if (entry.kind === "dry") {
      report.would_fetch.push({
        cik: candidate.issuer?.cik ?? null, ticker: candidate.issuer?.ticker ?? null,
        accession: candidate.external_id, form: candidate.form ?? null, accepted_at: candidate.accepted_at ?? null
      });
    }
    // A skipped parsed candidate is fetched again only when discovery offers it (a rewound cursor
    // or the backfill), so a post-acceptance deletion is detectable; the row key keeps it idempotent.
    if (entry.advance && !dryRun && candidate.subject) {
      transaction(db, () => advanceSourceCursor(db, source.descriptor.id, candidate.subject, {
        externalId: candidate.external_id, accepted_at: candidate.accepted_at ?? null, at
      }));
    }
    if (entry.kind === "error") {
      report.errors.push({
        stage: stageName, cik: candidate.issuer?.cik ?? null,
        ticker: candidate.issuer?.ticker ?? null, message: result.error.message
      });
    }
    return entry;
  };

  // Each source owns its own discovery and cursor subject; the job never names one. Health is kept
  // per source, so a House outage leaves the EDGAR stage and its candidates untouched.
  discovery: for (const registered of selected) {
    let source;
    try {
      source = validateSource(registered);
    } catch (err) {
      report.errors.push({ stage: "discovery", source: registered?.descriptor?.id ?? null, message: err.message });
      continue;
    }
    const sourceId = source.descriptor.id;
    const sourceReport = report.sources[sourceId] = {
      source_id: sourceId,
      label: source.descriptor.label ?? sourceId,
      status: "running",
      polled: 0,
      subjects: 0,
      subject_errors: 0,
      fetched: 0,
      stored: 0,
      rejects: 0,
      needs_ocr: 0,
      deletions: 0,
      throttled: false,
      error: null
    };
    const discovered = await stage(`source:${sourceId}`, () => source.discover({
      db,
      transport: transports[sourceId] ?? transport,
      members: universe,
      cursorFor: (subject) => sourceCursor(db, sourceId, subject),
      now,
      mode: "nightly"
    }));
    if (!discovered.ok) {
      sourceReport.status = "failed";
      sourceReport.error = discovered.error?.message ?? "Discovery failed.";
      Object.assign(report.stages[`source:${sourceId}`], {
        status: "failed", error: sourceReport.error, polled: 0
      });
      continue;
    }

    const plan = discovered.value;
    sourceReport.polled += plan.polled;
    report.issuers_polled += plan.polled;

    subjects: for (const subject of plan.subjects) {
      sourceReport.subjects += 1;
      if (subject.error) {
        sourceReport.subject_errors += 1;
        report.errors.push({
          stage: subject.error.stage ?? "issuer", source: sourceId,
          cik: subject.error.cik ?? subject.subject,
          ticker: subject.issuer?.ticker ?? null, message: subject.error.message
        });
        if (subject.error.throttled) { markThrottled(); break discovery; }
        continue;
      }
      for (const group of subject.groups) {
        for (const candidate of group.candidates) {
          const entry = await ingestCandidate(source, candidate);
          sourceReport.fetched += entry.fetched ?? 0;
          sourceReport.stored += entry.result?.row_keys?.length ?? 0;
          sourceReport.rejects += entry.rejects ?? 0;
          sourceReport.needs_ocr += entry.needsOcr ?? 0;
          sourceReport.deletions += entry.deletions ?? 0;
          if (entry.kind === "throttled") { sourceReport.throttled = true; markThrottled(); break discovery; }
          if (entry.kind === "error") { sourceReport.subject_errors += 1; continue subjects; }
        }
      }
    }

    // A source's day-level safety net (EDGAR's company index) follows its member discovery.
    for (const extra of plan.extra ?? []) {
      if (extra.error) {
        sourceReport.subject_errors += 1;
        report.errors.push({ stage: extra.error.stage ?? "index", source: sourceId, message: extra.error.message });
      }
      for (const candidate of extra.candidates ?? []) {
        const entry = await ingestCandidate(source, candidate, extra.error?.stage ?? "index");
        sourceReport.fetched += entry.fetched ?? 0;
        sourceReport.stored += entry.result?.row_keys?.length ?? 0;
        sourceReport.rejects += entry.rejects ?? 0;
        sourceReport.needs_ocr += entry.needsOcr ?? 0;
        sourceReport.deletions += entry.deletions ?? 0;
        if (entry.kind === "throttled") { sourceReport.throttled = true; markThrottled(); break discovery; }
      }
    }

    sourceReport.status = sourceReport.throttled
      || (sourceReport.subjects && sourceReport.subject_errors === sourceReport.subjects)
      ? "failed"
      : "ok";
    if (sourceReport.status === "failed" && !sourceReport.error) {
      sourceReport.error = sourceReport.throttled
        ? "Throttled by EDGAR during this source."
        : `${sourceReport.subject_errors} of ${sourceReport.subjects} subject(s) failed.`;
    }
    Object.assign(report.stages[`source:${sourceId}`], {
      status: sourceReport.status,
      polled: sourceReport.polled,
      fetched: sourceReport.fetched,
      stored: sourceReport.stored,
      rejects: sourceReport.rejects,
      needs_ocr: sourceReport.needs_ocr,
      deletions: sourceReport.deletions,
      error: sourceReport.error
    });
  }

  report.fetch_planned = report.would_fetch.length;
  const sourceStates = Object.values(report.sources);
  const allSourcesFailed = sourceStates.length > 0 && sourceStates.every((state) => state.status === "failed");
  report.stages.discovery = { stage: "discovery", status: report.throttled || allSourcesFailed ? "failed" : "ok" };

  // The ledger runs after discovery so a filing accepted tonight is in tonight's snapshot, and
  // after the price stage so the day's closes exist. Its entry fills always use the *next* close,
  // so a fresh pick can never be filled on the day it was made. A ledger failure is a partial run,
  // never a lost ingest.
  if (!dryRun && dataMeta(db).demo === false) {
    const day = etDate(now);
    await stage("ledger", async () => {
      if (prices) {
        report.prices = await priceLedgerDay(db, { transport: prices, day, now });
      }
      // A row stored before its trade-date close existed was unpriced at the store seam. Price it
      // from the cached history, then replay the alert days that close just made possible.
      const repriced = transaction(db, () => priceSignalsFromCache(db));
      if (repriced.length) {
        transaction(db, () => replayAlertsForSignals(db, repriced, { at, runId }));
      }
      report.ledger = transaction(db, () => runLedgerDay(db, { day, now, log }));
      if (report.ledger.corrections) log(`Ledger corrections appended: ${report.ledger.corrections}.`);
    });
  }

  // Raw XML ages out after the retention window, but only once no open pick or cohort cites it.
  // A retention failure is recorded separately and never changes the night's status.
  if (!dryRun && dataMeta(db).demo === false) {
    const retention = await stage("retention", () => prune(db, { now, rawDir }), { capture: false });
    if (retention.ok) {
      report.pruned_raw = retention.value.pruned;
      if (report.pruned_raw) log(`Pruned ${report.pruned_raw} raw XML document(s) past retention.`);
    } else {
      report.retention_error = `Raw XML prune failed: ${retention.error.message}`;
      log(report.retention_error);
    }
  }

  // A ledger failure is reported but never counted as an issuer failure: the ingest itself may
  // still have been complete. A throttle is always a failed run, even when earlier issuers
  // succeeded, because discovery did not finish; the cursors that did advance stay advanced.
  // Retention is not in `errors`, so it never turns a clean night partial.
  const issuerErrors = report.errors.filter((error) => error.stage === "issuer").length;
  const stageErrors = report.errors.filter((error) => error.stage !== "issuer").length;
  const failed = issuerErrors > 0 && issuerErrors === report.issuers_polled;
  const failedSources = sourceStates.filter((state) => state.status === "failed").length;
  const detail = report.errors
    .map((e) => `${e.source ?? e.ticker ?? "issuer"} (${e.cik ?? e.stage}): ${e.message}`)
    .join("; ");
  const errorText = report.throttled
    ? `Throttled by EDGAR. ${detail ? `${detail}. ` : ""}Resume after the cooldown with: ${INGEST_RESUME_COMMAND}`
    : detail || null;
  const status = report.throttled || (failedSources && failedSources === sourceStates.length)
    ? "failed"
    : failedSources || stageErrors
      ? "partial"
      : failed ? "failed" : issuerErrors ? "partial" : "ok";
  log(
    dryRun
      ? `Dry run: ${report.fetch_planned} filing(s) would be fetched and stored across ${report.issuers_polled} issuer(s).`
      : `Ingest ${status}: ${report.issuers_polled} issuer(s) polled, ${report.filings_fetched} fetched, ` +
        `${report.signals_stored} signal(s) stored, ${report.rejects} rejected, ${report.deletions} tolerated deletion(s).`
  );
  if (report.throttled) {
    log(`EDGAR throttled the pass. Wait ${SEC_THROTTLE_COOLDOWN_MINUTES} minutes, then resume: ${INGEST_RESUME_COMMAND}`);
  }
  return finish(status, {
    issuersPolled: report.issuers_polled,
    fetched: dryRun ? 0 : report.filings_fetched,
    stored: report.signals_stored,
    rejects: report.rejects,
    error: errorText?.slice(0, 2000) ?? null,
    // Only a night with at least one priced score is a truthful `as_of`.
    asOf: Boolean(report.ledger && report.ledger.priced > 0)
  });
}



