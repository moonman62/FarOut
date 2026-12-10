// The nightly ingest job: cheap exit, bounded discovery, one store per accession, run record.
//
// `runDaily(db, { transport, now })` is the one seam the job suite drives. It is single-flight,
// exits before any transport call on a weekend or exchange holiday, advances a per-issuer cursor
// only after a filing is stored or rejected, and never wraps the whole run in one transaction —
// storeFiling owns its own transaction and the cursor write joins it.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INGEST_STALE_RUN_MINUTES, RAW_DIR } from "./config.js";
import { transaction } from "./db.js";
import { selectNewFilings } from "./discovery.js";
import { recordDeletedFiling, storeFiling } from "./filings.js";
import { runLedgerDay } from "./ledger-run.js";
import { etDate, marketClosedReason } from "./market-calendar.js";
import { priceLedgerDay } from "./prices.js";
import { pruneRawXml } from "./retention.js";
import {
  advanceIngestCursor,
  dataMeta,
  finishIngestRun,
  inboxState,
  ingestCursor,
  ingestUniverse,
  latestIngestRun,
  setMetaValue,
  startIngestRun
} from "./repo.js";

const tolerated = (status) => status === 403 || status === 404;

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
    would_fetch: [],
    errors: []
  };
}

/**
 * Run one discovery pass.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{transport: {submissions:Function, fetchAccession:Function}, now?: Date, dryRun?: boolean,
 *          trigger?: string, rawDir?: string|null, log?: Function, staleMinutes?: number}} options
 */
export async function runDaily(db, {
  transport,
  prices = null,
  now = new Date(),
  dryRun = false,
  trigger = "manual",
  rawDir = RAW_DIR,
  log = () => {},
  staleMinutes = INGEST_STALE_RUN_MINUTES
} = {}) {
  if (!transport) throw new Error("runDaily needs a transport.");

  const at = now.toISOString();
  const running = latestIngestRun(db);
  if (running?.status === "running" && now.getTime() - Date.parse(running.started_at) <= staleMinutes * 60_000) {
    log(`Ingest already running since ${running.started_at}; nothing to do.`);
    return { ...reportBase(running.id, dryRun), status: "skipped", skipped_reason: "An ingest run is already running." };
  }

  const runId = startIngestRun(db, { at, trigger, dryRun });
  const report = reportBase(runId, dryRun);

  const finish = (status, extra = {}) => {
    const finishedAt = new Date().toISOString();
    finishIngestRun(db, runId, {
      at: finishedAt,
      status,
      issuersPolled: extra.issuersPolled ?? 0,
      fetched: extra.fetched ?? 0,
      stored: extra.stored ?? 0,
      rejects: extra.rejects ?? 0,
      error: extra.error ?? null
    });
    // Every payload's `as_of` dates the prices and scores the run left behind; a dry run wrote
    // nothing, so it never moves it.
    if (!dryRun) setMetaValue(db, "as_of", finishedAt);
    report.status = status;
    return report;
  };

  const skip = (reason) => {
    log(reason);
    report.skipped_reason = reason;
    return finish("skipped", { error: reason });
  };

  const universe = ingestUniverse(db);
  if (!universe.length) {
    return skip("The universe is empty; run pnpm universe before the first ingest.");
  }

  const closed = marketClosedReason(now);
  if (closed) return skip(`Market closed. ${closed.message} Nothing was fetched.`);

  const documentUrl = (cik, accession, name) =>
    `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${String(accession).replace(/-/g, "")}/${name ?? ""}`;

  for (const issuer of universe) {
    report.issuers_polled++;
    let submissions;
    try {
      submissions = await transport.submissions(issuer.cik);
    } catch (err) {
      report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: err.message });
      continue;
    }

    const { selected } = selectNewFilings(submissions, { cursor: ingestCursor(db, issuer.cik), now });

    for (const candidate of selected) {
      const known = inboxState(db, candidate.accession);
      // A parsed accession is fetched again only when discovery offers it (a rewound cursor or the
      // backfill), so a post-acceptance deletion is detectable; the row key makes that idempotent.
      const refetchable = known === null || known === "fetched" || known === "parsed";
      if (!refetchable) {
        if (!dryRun) transaction(db, () => advanceIngestCursor(db, issuer.cik, { accession: candidate.accession, acceptedAt: candidate.acceptedAt, at }));
        continue;
      }

      if (dryRun) {
        report.would_fetch.push({
          cik: issuer.cik, ticker: issuer.ticker, accession: candidate.accession,
          form: candidate.form, accepted_at: candidate.acceptedAt
        });
        continue;
      }

      let document;
      try {
        document = await transport.fetchAccession(issuer.cik, candidate.accession);
      } catch (err) {
        if (!tolerated(err.status)) {
          report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: err.message });
          break;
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
        report.errors.push({ cik: issuer.cik, ticker: issuer.ticker, message: err.message });
        break;
      }

      report.filings_fetched++;
      if (outcome.state === "rejected") report.rejects++;
      else report.signals_stored += outcome.row_keys.length;
    }
  }

  report.fetch_planned = report.would_fetch.length;

  // The ledger runs after discovery so a filing accepted tonight is in tonight's snapshot, and
  // after the price stage so the day's closes exist. Its entry fills always use the *next* close,
  // so a fresh pick can never be filled on the day it was made. A ledger failure is a partial run,
  // never a lost ingest.
  if (!dryRun && dataMeta(db).demo === false) {
    const day = etDate(now);
    try {
      if (prices) {
        report.prices = await priceLedgerDay(db, { transport: prices, day, now });
      }
      report.ledger = transaction(db, () => runLedgerDay(db, { day, now, log }));
      if (report.ledger.corrections) log(`Ledger corrections appended: ${report.ledger.corrections}.`);
    } catch (err) {
      report.errors.push({ cik: "ledger", ticker: null, message: `Ledger day failed: ${err.message}` });
    }
  }

  // Raw XML ages out after the retention window, but only once no open pick or cohort cites it.
  // A retention failure is reported and never counted as an issuer failure.
  if (!dryRun && dataMeta(db).demo === false) {
    try {
      report.pruned_raw = pruneRawXml(db, { now, rawDir }).pruned;
      if (report.pruned_raw) log(`Pruned ${report.pruned_raw} raw XML document(s) past retention.`);
    } catch (err) {
      report.errors.push({ cik: "retention", ticker: null, message: `Raw XML prune failed: ${err.message}` });
    }
  }

  // A ledger failure is reported but never counted as an issuer failure: the ingest itself may
  // still have been complete.
  const issuerErrors = report.errors.filter((error) => error.cik !== "ledger" && error.cik !== "retention").length;
  const failed = issuerErrors > 0 && issuerErrors === report.issuers_polled;
  const errorText = report.errors.length
    ? report.errors.map((e) => `${e.ticker ?? "issuer"} (${e.cik}): ${e.message}`).join("; ").slice(0, 2000)
    : null;
  const status = report.errors.length ? (failed ? "failed" : "partial") : "ok";
  log(
    dryRun
      ? `Dry run: ${report.fetch_planned} filing(s) would be fetched and stored across ${report.issuers_polled} issuer(s).`
      : `Ingest ${status}: ${report.issuers_polled} issuer(s) polled, ${report.filings_fetched} fetched, ` +
        `${report.signals_stored} signal(s) stored, ${report.rejects} rejected, ${report.deletions} tolerated deletion(s).`
  );
  return finish(status, {
    issuersPolled: report.issuers_polled,
    fetched: dryRun ? 0 : report.filings_fetched,
    stored: report.signals_stored,
    rejects: report.rejects,
    error: errorText
  });
}
