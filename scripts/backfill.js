// Calibration backfill command. Twelve months of Form 4 and House PTR history, live desk only,
// manual.
//
//   pnpm backfill            walk the universe history and store calibration signals
//   pnpm backfill:dry        walk the pages and print the count; store nothing
//   pnpm backfill:report     print the role evidence and biases without touching EDGAR
//
// `--restart` clears per-issuer progress; `--months N` and `--limit N` narrow the run. The command
// targets the live database only; it never opens the demo file.

import { parseArgs } from "node:util";
import { BACKFILL_MONTHS, DB_PATH, MODE, RAW_DIR } from "../src/config.js";
import { requireContact } from "../src/contact.js";
import { openDb } from "../src/db.js";
import { calibrationReport } from "../src/calibration.js";
import { createFinraTransport } from "../src/finra.js";
import { createHouseTransport } from "../src/house.js";
import { createYahooTransport } from "../src/prices.js";
import { runBackfill } from "../src/run-backfill.js";
import { createSecTransport } from "../src/sec.js";

const positive = (raw) => {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function usage() {
  console.log("Usage: pnpm backfill [--dry-run] [--restart] [--report] [--months N] [--limit N]");
  console.log("Twelve months of Form 4 and House PTR history for calibration; writes no ledger pick or cohort.");
  console.log("  --dry-run   count the filings inside the window and store nothing");
  console.log("  --restart   clear progress and walk completed names and pages again");
  console.log("  --report    print role-prior evidence from stored calibration rows, no network");
  console.log("  --months N  window width in months (default 12)");
  console.log("  --limit N   only the first N universe names or House subjects");
}

function printReport(report) {
  console.log(`Calibration evidence computed at ${report.generated_at} · horizon ${report.horizon_days} trading days · usable from ${report.usable_from} rows`);
  const run = report.backfill;
  console.log(run
    ? `Last backfill ${run.run_id}: ${run.status}, ${run.issuers_done}/${run.issuers_total} issuer(s), evaluated ${run.evaluated}, pending ${run.pending}`
    : "No backfill has run yet.");
  console.log("");
  console.log("role                 prior  n     hits  empirical  posterior  usable");
  for (const item of report.items) {
    console.log(
      `${item.role.padEnd(20)} ${String(item.prior).padEnd(6)} ${String(item.n).padEnd(5)} ` +
      `${String(item.hits).padEnd(5)} ${String(item.empirical ?? "-").padEnd(10)} ` +
      `${String(item.posterior).padEnd(10)} ${item.usable ? "yes" : "no"}`
    );
  }
  console.log("");
  console.log("Operator notes:");
  for (const note of report.operator_notes) console.log(`- ${note}`);
}

let options;
try {
  options = parseArgs({
    args: process.argv.slice(2),
    options: {
      "dry-run": { type: "boolean", default: false },
      restart: { type: "boolean", default: false },
      report: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      months: { type: "string" },
      limit: { type: "string" }
    },
    allowPositionals: false
  }).values;
} catch (err) {
  console.error(err.message);
  process.exit(2);
}

if (options.help) {
  usage();
  process.exit(0);
}
const months = options.months === undefined ? BACKFILL_MONTHS : positive(options.months);
const limit = options.limit === undefined ? null : positive(options.limit);
if (!months || (options.limit !== undefined && !limit)) {
  console.error("--months and --limit need a positive whole number.");
  process.exit(2);
}

if (MODE !== "live") {
  console.error("The backfill is a live-desk job and this is the demo database. Nothing ran.");
  console.error('Live desk: PowerShell: $env:FAROUT_MODE="live"; pnpm backfill');
  process.exit(1);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  if (options.report) {
    printReport(calibrationReport(db));
  } else {
    // The report path is offline; the walk needs the declared contact before any call.
    try {
      requireContact();
    } catch (err) {
      console.error(err.message);
      process.exit(2);
    }
    const report = await runBackfill(db, {
      transport: {
        ...createSecTransport(), ...createYahooTransport(), ...createHouseTransport(), ...createFinraTransport()
      },
      dryRun: options["dry-run"],
      restart: options.restart,
      months,
      limit,
      trigger: options["dry-run"] ? "manual-dry-run" : "manual",
      rawDir: RAW_DIR,
      log: (line) => console.log(line)
    });

    if (report.status === "skipped") {
      console.log(`Backfill skipped: ${report.skipped_reason}`);
      if (/universe is empty/.test(report.skipped_reason)) {
        console.log("Resolve the committed universe first: pnpm universe:dry, then pnpm universe.");
      }
    } else if (report.dry_run) {
      for (const item of report.would_fetch) {
        console.log(`  would fetch ${item.form} ${item.accession} for ${item.ticker} (accepted ${item.accepted_at})`);
      }
      console.log(`Dry run ${report.run_id}: ${report.would_fetch.length} filing(s) would be fetched; nothing was stored.`);
    } else {
      console.log(`Run ${report.run_id} finished ${report.status}.`);
      console.log(`Issuers done: ${report.issuers_done}/${report.issuers_total} · signals stored: ${report.signals_stored} · rejects: ${report.rejects} · deletions: ${report.deletions}`);
      console.log(`Priors re-fetched: ${report.priors_refetched} · cycles skipped: ${report.cycles_skipped}`);
      console.log(`Evaluated: ${report.evaluated} · pending: ${report.pending}. Inspect with pnpm backfill:report.`);
      if (report.errors.length) {
        console.error("Issuer errors (the page stays put for the next run):");
        for (const error of report.errors) console.error(`  ${error.ticker ?? "run"}: ${error.message}`);
      }
    }

    if (report.status === "failed") process.exitCode = 1;
  }
} catch (err) {
  console.error(`Backfill failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
