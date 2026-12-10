// Ingest entry. `pnpm ingest` is the manual fallback for the 23:30 ET schedule.
//
//   pnpm ingest              one real discovery pass against the active universe + watchlist
//   pnpm ingest --dry-run    the same pass, listing what it would fetch and store, writing nothing
//   pnpm ingest --date=...   pretend it is that New York date (weekend/holiday checks included)
//
// The SEC transport declares the contact User-Agent and paces at one request per second.

import { parseArgs } from "node:util";
import { DB_PATH, MODE, RAW_DIR } from "./config.js";
import { openDb } from "./db.js";
import { createYahooTransport } from "./prices.js";
import { runDaily } from "./run-daily.js";
import { createSecTransport } from "./sec.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean", default: false },
      date: { type: "string" }
    },
    allowPositionals: false
  });
  if (values.date && !DATE.test(values.date)) throw new Error(`--date needs YYYY-MM-DD, got "${values.date}".`);
  return { dryRun: values["dry-run"], date: values.date ?? null };
}

function nowFor(date) {
  // Noon in New York for the chosen day, so the calendar check sees the intended date.
  return date ? new Date(`${date}T17:00:00.000Z`) : new Date();
}

let options;
try {
  options = parseOptions(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exit(2);
}

if (MODE !== "live") {
  console.log("Ingest ran against the demo database. Nothing was fetched.");
  console.log('Use the live desk: PowerShell: $env:FAROUT_MODE="live"; pnpm ingest');
} else {
  const db = openDb(DB_PATH, { mode: MODE });
  try {
    const report = await runDaily(db, {
      transport: createSecTransport(),
      prices: createYahooTransport(),
      now: nowFor(options.date),
      dryRun: options.dryRun,
      trigger: options.date ? "manual-backdated" : "manual",
      rawDir: RAW_DIR,
      log: (line) => console.log(line)
    });

    if (report.skipped_reason?.includes("universe is empty")) {
      console.log("Live ingest foundation ready: no issuer was polled.");
      console.log("Resolve the committed universe first: pnpm universe:dry, then pnpm universe.");
    } else if (report.status === "skipped") {
      console.log(`Run ${report.run_id} skipped; no transport call was made.`);
    } else if (report.dry_run) {
      for (const item of report.would_fetch) {
        console.log(`  would fetch ${item.form} ${item.accession} for ${item.ticker} (accepted ${item.accepted_at})`);
      }
      console.log(`Dry run ${report.run_id}: ${report.fetch_planned} filing(s) would be fetched; nothing was written.`);
    } else {
      console.log(`Run ${report.run_id} finished ${report.status}.`);
      if (report.signals_stored) console.log(`Signals stored: ${report.signals_stored}.`);
      if (report.rejects) console.log(`Rejected filings kept in the inbox: ${report.rejects}.`);
      if (report.deletions) console.log(`Tolerated post-acceptance deletions: ${report.deletions}.`);
      if (report.ledger) {
        console.log(
          `Ledger ${report.ledger.day}: snapshot ${report.ledger.snapshot ? "created" : "already materialised"}, ` +
          `${report.ledger.long_book} long / ${report.ledger.short_book} short pick(s), ` +
          `${report.ledger.cohorts_opened} cohort(s) opened, ${report.ledger.entries_filled} entry fill(s), ` +
          `${report.ledger.entries_unpriced} unpriced, ${report.ledger.closed} close(s).`
        );
      }
      if (report.errors.length) {
        console.error("Issuer errors (the cursor stays put for the next run):");
        for (const error of report.errors) console.error(`  ${error.ticker ?? "issuer"} (${error.cik}): ${error.message}`);
      }
    }

    if (report.status === "failed") process.exitCode = 1;
  } catch (err) {
    console.error(`Ingest failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
