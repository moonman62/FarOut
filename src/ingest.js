// Ingest entry. `pnpm ingest` is the manual fallback for the 23:30 ET schedule.
//
//   pnpm ingest                 one real discovery pass against the active universe + watchlist
//   pnpm ingest --dry-run       the same pass, listing what it would fetch and store, writing nothing
//   pnpm ingest --date=...      pretend it is that New York date (weekend/holiday checks included)
//   pnpm ingest:resume          clear a throttle cooldown and resume from the cursors
//   pnpm ingest --log-file=...  also append to the rotating nightly log (--quiet silences stdout)
//
// The SEC transport declares the contact User-Agent and paces at one request per second.

import { parseArgs } from "node:util";
import {
  DB_PATH,
  INGEST_LOG_KEEP,
  INGEST_LOG_MAX_BYTES,
  INGEST_LOG_PATH,
  MODE,
  RAW_DIR
} from "./config.js";
import { requireContact } from "./contact.js";
import { openDb } from "./db.js";
import { createYahooTransport } from "./prices.js";
import { createFinraTransport } from "./finra.js";
import { createHouseTransport } from "./house.js";
import { createOccTransport } from "./sources/occ.js";
import { runDaily } from "./run-daily.js";
import { createSecTransport } from "./sec.js";
import { getSource } from "./sources/index.js";
import { createRotatingLog } from "./rotating-log.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean", default: false },
      resume: { type: "boolean", default: false },
      quiet: { type: "boolean", default: false },
      "log-file": { type: "string" },
      date: { type: "string" },
      source: { type: "string", multiple: true }
    },
    allowPositionals: false
  });
  if (values.date && !DATE.test(values.date)) throw new Error(`--date needs YYYY-MM-DD, got "${values.date}".`);
  // `--source=a --source=b` and `--source=a,b` both read; the flag may repeat.
  const only = values.source?.length
    ? values.source.flatMap((value) => value.split(",")).map((id) => id.trim()).filter(Boolean)
    : null;
  for (const id of only ?? []) {
    if (!getSource(id)) throw new Error(`--source names no registered source: "${id}".`);
  }
  return {
    dryRun: values["dry-run"],
    resume: values.resume,
    quiet: values.quiet,
    logFile: values["log-file"] === "" ? INGEST_LOG_PATH : values["log-file"] ?? null,
    date: values.date ?? null,
    only
  };
}

function nowFor(date) {
  // Noon in New York for the chosen day, so the calendar check sees the intended date.
  return date ? new Date(`${date}T17:00:00.000Z`) : new Date();
}

let options;
try {
  options = parseOptions(process.argv.slice(2));
} catch (err) {
  console.error(`Ingest option error: ${err.message}`);
  process.exit(2);
}

const log = options.logFile
  ? createRotatingLog(options.logFile, { maxBytes: INGEST_LOG_MAX_BYTES, keep: INGEST_LOG_KEEP })
  : null;
const say = (line) => { if (!options.quiet) console.log(line); log?.write(line); };
const warn = (line) => { console.error(line); log?.write(`ERROR ${line}`); };

if (MODE !== "live") {
  say("Ingest ran against the demo database. Nothing was fetched.");
  say('Use the live desk: PowerShell: $env:FAROUT_MODE="live"; pnpm ingest');
} else {
  try {
    requireContact();
  } catch (err) {
    warn(err.message);
    log?.close();
    process.exit(2);
  }
  const db = openDb(DB_PATH, { mode: MODE });
  try {
    const report = await runDaily(db, {
      only: options.only,
      transport: createSecTransport(),
      transports: {
        "house-ptr": createHouseTransport(),
        "finra-short": createFinraTransport(),
        "occ-options": createOccTransport()
      },
      prices: createYahooTransport(),
      now: nowFor(options.date),
      dryRun: options.dryRun,
      resume: options.resume,
      trigger: options.only ? "manual-source" : options.resume ? "manual-resume" : options.date ? "manual-backdated" : "manual",
      rawDir: RAW_DIR,
      log: say
    });

    if (report.skipped_reason?.includes("universe is empty")) {
      say("Live ingest foundation ready: no issuer was polled.");
      say("Resolve the committed universe first: pnpm universe:dry, then pnpm universe.");
    } else if (report.status === "skipped") {
      say(`Run ${report.run_id ?? "(none)"} skipped; no transport call was made.`);
      if (report.throttled) say(`Resume after the cooldown with: ${report.resume_command}`);
    } else if (report.dry_run) {
      for (const item of report.would_fetch) {
        say(`  would fetch ${item.form} ${item.accession} for ${item.ticker} (accepted ${item.accepted_at})`);
      }
      say(`Dry run ${report.run_id}: ${report.fetch_planned} filing(s) would be fetched; nothing was written.`);
      if (report.throttled) {
        say(`EDGAR throttled the pass. Wait ${report.throttle_until}, then resume: ${report.resume_command}`);
      }
    } else {
      say(`Run ${report.run_id} finished ${report.status}.`);
      if (report.signals_stored) say(`Signals stored: ${report.signals_stored}.`);
      if (report.needs_ocr) say(`Documents awaiting OCR: ${report.needs_ocr}.`);
      if (report.rejects) say(`Rejected filings kept in the inbox: ${report.rejects}.`);
      if (report.deletions) say(`Tolerated post-acceptance deletions: ${report.deletions}.`);
      if (report.ledger) {
        say(
          `Ledger ${report.ledger.day}: snapshot ${report.ledger.snapshot ? "created" : "already materialised"}, ` +
          `${report.ledger.long_book} long / ${report.ledger.short_book} short pick(s), ` +
          `${report.ledger.cohorts_opened} cohort(s) opened, ${report.ledger.entries_filled} entry fill(s), ` +
          `${report.ledger.entries_unpriced} unpriced, ${report.ledger.closed} close(s).`
        );
      }
      if (report.throttled) {
        say(`EDGAR throttled the pass. Wait for the cooldown, then resume: ${report.resume_command}`);
        say("Throttle steps are in docs/RUNBOOK.md.");
      }
      if (report.errors.length) {
        warn("Issuer errors (the cursor stays put for the next run):");
        for (const error of report.errors) warn(`  [${error.stage}] ${error.ticker ?? "issuer"} (${error.cik ?? "-"}): ${error.message}`);
      }
      if (report.retention_error) warn(report.retention_error);
    }

    if (report.status === "failed") process.exitCode = 1;
  } catch (err) {
    warn(`Ingest failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
    log?.close();
  }
}
