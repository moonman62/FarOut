// Re-open one rejected filing after a parser or fixture fix.
//
//   pnpm filings:retry 0001628280-26-071170
//
// The inbox row returns to `fetched` and its issuer's cursor is rewound, so the next ingest
// rediscovers and refetches the accession. Only the seven-day catch-up window applies; an older
// rejection needs the backfill. No network call happens here.

import { DB_PATH, MODE } from "../src/config.js";
import { openDb } from "../src/db.js";
import { retryRejectedFiling } from "../src/repo.js";

const accession = process.argv.slice(2).find((arg) => !arg.startsWith("-"));

if (!accession || process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: pnpm filings:retry <accession>");
  console.log("Re-opens a rejected inbox row and rewinds the cursor so the next ingest refetches it.");
  process.exit(accession ? 0 : 2);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  if (MODE !== "live") console.log(`Running against the demo database (${DB_PATH}); the inbox is a live-desk surface.`);
  const at = new Date().toISOString();
  const row = retryRejectedFiling(db, accession, {
    at,
    note: `Reopened for retry at ${at} after an operator fix.`
  });
  if (!row) {
    const state = db.prepare("SELECT state FROM filings_inbox WHERE accession = ?").get(accession)?.state;
    console.error(state ? `Accession ${accession} is ${state}, not rejected.` : `No inbox row for ${accession}.`);
    process.exitCode = 1;
  } else {
    console.log(`Reopened ${accession} (${row.ticker ?? row.cik}); the cursor for ${row.cik} was rewound.`);
    console.log("Run `pnpm ingest:dry` to confirm it is offered, then `pnpm ingest`.");
  }
} catch (err) {
  console.error("Retry failed:", err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
