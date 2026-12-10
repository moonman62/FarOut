// The nightly ingest job: cheap exit, bounded discovery, one store per accession, run record.
//
// `runDaily(db, { transport, now })` is the one seam the job suite drives. It is single-flight,
// exits before any transport call on a weekend or exchange holiday, advances a per-issuer cursor
// only after a filing is stored or rejected, and never wraps the whole run in one transaction —
// storeFiling owns its own transaction and the cursor write joins it.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  INGEST_RESUME_COMMAND,
  INGEST_STALE_RUN_MINUTES,
  RAW_DIR,
  SEC_THROTTLE_COOLDOWN_MINUTES
} from "./config.js";
import { transaction } from "./db.js";
import { parseCompanyIndex, parseDailyIndexJson, selectIndexFilings } from "./company-index.js";
import { selectNewFilings } from "./discovery.js";
import { recordDeletedFiling, storeFiling } from "./filings.js";
import { runLedgerDay } from "./ledger-run.js";
import { etDate, marketClosedReason } from "./market-calendar.js";
import { priceLedgerDay } from "./prices.js";
import { pruneRawXml } from "./retention.js";
import {
  advanceIngestCursor,
  clearMetaValue,
  dataMeta,
  finishIngestRun,
  getMetaValue,
  inboxState,
  ingestCursor,
  ingestUniverse,
  latestIngestRun,
  setMetaValue,
  startIngestRun
} from "./repo.js";

const tolerated = (status) => status === 403 || status === 404;
const padCik = (cik) => String(cik ?? "").replace(/\D/g, "").padStart(10, "0").slice(-10);
// EDGAR's fair-access answers: 403 (no or rejected identity) and 429 (too fast). Both mean
// "stop and come back later", unlike a 403 on one accession, which is a tolerated deletion.
const throttledStatus = (status) => status === 403 || status === 429;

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
    rejects: 0,
    deletions: 0,
    pruned_raw: 0,
    throttled: false,
    throttle_until: null,
    resume_command: null,
    retention_error: null,
    stages: {},
    would_fetch: [],
    errors: []
  };
}

/**
 * Run one discovery pass.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{transport: {submissions:Function, fetchAccession:Function, companyIndex?:Function,
 *          dailyIndexJson?:Function}, now?: Date, dryRun?: boolean, trigger?: string,
 *          rawDir?: string|null, log?: Function, staleMinutes?: number, resume?: boolean,
 *          prune?: Function}} options
 */
export async function runDaily(db, {
  transport,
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

  const universe = ingestUniverse(db);
  if (!universe.length) {
    return skip("The universe is empty; run pnpm universe before the first ingest.");
  }

  const closed = marketClosedReason(now);
  if (closed) return skip(`Market closed. ${closed.message} Nothing was fetched.`);

  const documentUrl = (cik, accession, name) =>
    `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${String(accession).replace(/-/g, "")}/${name ?? ""}`;

  /**
   * Fetch, store and cursor one candidate. Returns a small outcome the caller uses for control:
   * `throttled` stops discovery, `error` stops the issuer, everything else continues.
   */
  const ingestCandidate = async (candidate, issuer) => {
    const known = inboxState(db, candidate.accession);
    // A parsed accession is fetched again only when discovery offers it (a rewound cursor or the
    // backfill), so a post-acceptance deletion is detectable; the row key makes that idempotent.
    const refetchable = known === null || known === "fetched" || known === "parsed";
    if (!refetchable) {
      if (!dryRun) transaction(db, () => advanceIngestCursor(db, issuer.cik, { accession: candidate.accession, acceptedAt: candidate.acceptedAt, at }));
      return "skipped";
    }

    if (dryRun) {
      report.would_fetch.push({
        cik: issuer.cik, ticker: issuer.ticker, accession: candidate.accession,
        form: candidate.form, accepted_at: candidate.acceptedAt
      });
      return "dry";
    }

    let document;
    try {
      document = await transport.fetchAccession(issuer.cik, candidate.accession);
    } catch (err) {
      // A 403 on one accession is a tolerated deletion; a 429 is EDGAR's throttle.
      if (err.status === 429) {
        report.errors.push({ stage: "issuer", cik: issuer.cik, ticker: issuer.ticker, message: err.message });
        return "throttled";
      }
      if (!tolerated(err.status)) {
        report.errors.push({ stage: "issuer", cik: issuer.cik, ticker: issuer.ticker, message: err.message });
        return "error";
      }
      // Post-acceptance deletions happen; the accession keeps its evidence and leaves the index.
      transaction(db, () => {
        recordDeletedFiling(db, {
          accession: candidate.accession, cik: issuer.cik, ticker: issuer.ticker,
          formType: candidate.form, filedAt: candidate.acceptedAt, fetchedAt: at, status: err.status,
          ingestRunId: runId
        });
        advanceIngestCursor(db, issuer.cik, { accession: candidate.accession, acceptedAt: candidate.acceptedAt, at });
      });
      report.deletions++;
      return "deleted";
    }

    let rawPath = null;
    if (rawDir) {
      mkdirSync(rawDir, { recursive: true });
      rawPath = join(rawDir, `${candidate.accession.replace(/[^0-9A-Za-z-]/g, "")}.xml`);
      writeFileSync(rawPath, document.xml ?? "");
    }

    let outcome;
    try {
      outcome = transaction(db, () => {
        const stored = storeFiling(db, {
          accession: candidate.accession, cik: issuer.cik, ticker: issuer.ticker,
          formType: candidate.form, filedAt: candidate.acceptedAt, fetchedAt: at,
          rawXml: document.xml, rawPath,
          sourceUrl: document.url ?? documentUrl(issuer.cik, candidate.accession, document.name),
          rawDocumentName: document.name, ingestRunId: runId
        });
        advanceIngestCursor(db, issuer.cik, { accession: candidate.accession, acceptedAt: candidate.acceptedAt, at });
        return stored;
      });
    } catch (err) {
      report.errors.push({ stage: "issuer", cik: issuer.cik, ticker: issuer.ticker, message: err.message });
      return "error";
    }

    report.filings_fetched++;
    if (outcome.state === "rejected") report.rejects++;
    else report.signals_stored += outcome.row_keys.length;
    return "stored";
  };

  // Accessions submissions already offered, so the index safety net never fetches one twice.
  const seen = new Set();
  const issuersByCik = new Map(universe.map((issuer) => [padCik(issuer.cik), issuer]));

  discovery: for (const issuer of universe) {
    report.issuers_polled++;
    let submissions;
    try {
      submissions = await transport.submissions(issuer.cik);
    } catch (err) {
      report.errors.push({ stage: "issuer", cik: issuer.cik, ticker: issuer.ticker, message: err.message });
      if (throttledStatus(err.status)) {
        markThrottled();
        break discovery;
      }
      continue;
    }

    const { selected } = selectNewFilings(submissions, { cursor: ingestCursor(db, issuer.cik), now });

    for (const candidate of selected) {
      seen.add(candidate.accession);
      const outcome = await ingestCandidate(candidate, issuer);
      if (outcome === "throttled") {
        markThrottled();
        break discovery;
      }
      if (outcome === "error") break;
    }
  }

  // The daily company index is the safety net for a submissions miss. It runs after submissions,
  // keeps only universe CIKs and forms 4/4A, and dedupes accessions already offered. The JSON index
  // is the fallback when the text index has not been built. A missing index is not an error.
  if (typeof transport.companyIndex === "function") {
    await stage("index", async () => {
      const day = etDate(now);
      const text = await transport.companyIndex(day);
      const rows = text == null
        ? (typeof transport.dailyIndexJson === "function" ? parseDailyIndexJson(await transport.dailyIndexJson(day)) : [])
        : parseCompanyIndex(text);
      for (const row of selectIndexFilings(rows, { universeCiks: issuersByCik.keys(), exclude: seen })) {
        const issuer = issuersByCik.get(row.cik);
        seen.add(row.accession);
        const outcome = await ingestCandidate({
          accession: row.accession, form: row.form, acceptedAt: `${row.filedAt}T23:59:59.000Z`
        }, issuer);
        if (outcome === "throttled") markThrottled();
      }
    });
  }

  report.fetch_planned = report.would_fetch.length;
  report.stages.discovery = { stage: "discovery", status: report.throttled ? "failed" : "ok" };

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
  const detail = report.errors
    .map((e) => `${e.ticker ?? "issuer"} (${e.cik ?? e.stage}): ${e.message}`)
    .join("; ");
  const errorText = report.throttled
    ? `Throttled by EDGAR. ${detail ? `${detail}. ` : ""}Resume after the cooldown with: ${INGEST_RESUME_COMMAND}`
    : detail || null;
  const status = report.throttled
    ? "failed"
    : stageErrors
      ? "partial"
      : issuerErrors ? (failed ? "failed" : "partial") : "ok";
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
