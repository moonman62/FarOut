// Re-open one rejected filing after a parser or fixture fix, and refetch it through intake.
//
//   pnpm filings:retry 0001628280-26-071170
//
// The inbox row returns to `fetched` and its issuer's cursor is rewound, then the accession is
// fetched and stored through the same intake seam the nightly and backfill use. If the fetch
// fails the row stays reopened and the cursor stays rewound, so the next ingest also offers it.
// The cursor is only put back after a stored or tolerated-deletion outcome.

import { DB_PATH, MODE, RAW_DIR } from "../src/config.js";
import { requireContact } from "../src/contact.js";
import { openDb } from "../src/db.js";
import { createHouseTransport } from "../src/house.js";
import { retryFiling } from "../src/retry.js";
import { createSecTransport } from "../src/sec.js";

const accession = process.argv.slice(2).find((arg) => !arg.startsWith("-"));

if (!accession || process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: pnpm filings:retry <accession>");
  console.log("Re-opens a rejected inbox row, refetches it through intake and restores the cursor.");
  process.exit(accession ? 0 : 2);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  if (MODE !== "live") console.log(`Running against the demo database (${DB_PATH}); the inbox is a live-desk surface.`);
  const at = new Date().toISOString();

  let transports = null;
  try {
    requireContact();
    transports = { "sec-form4": createSecTransport(), "house-ptr": createHouseTransport() };
  } catch (err) {
    console.warn(`${err.message.split("\n")[0]} The accession is reopened but not refetched.`);
  }

  if (!transports) {
    const { inboxRow, retryRejectedFiling } = await import("../src/repo.js");
    const known = inboxRow(db, accession);
    const reopened = retryRejectedFiling(db, accession, {
      at, sourceId: known?.source_id ?? null, note: `Reopened for retry at ${at} after an operator fix.`
    });
    if (!reopened) {
      console.error(`Accession ${accession} is not rejected or unknown.`);
      process.exitCode = 1;
    } else {
      console.log(`Reopened ${accession} (${reopened.ticker ?? reopened.cik ?? reopened.subject}); the cursor was rewound.`);
      console.log("Run `pnpm ingest` once the contact is set.");
    }
  } else {
    const result = await retryFiling(db, accession, { transports, at, rawDir: RAW_DIR });
    if (!result.reopened) {
      const { inboxState } = await import("../src/repo.js");
      const state = inboxState(db, accession);
      console.error(state ? `Accession ${accession} is ${state}, not rejected.` : `No inbox row for ${accession}.`);
      process.exitCode = 1;
    } else {
      switch (result.outcome) {
        case "parsed":
          console.log(`Reopened and stored ${accession}: ${result.row_keys.length} row(s) now in the index.`);
          break;
        case "rejected":
          console.log(`Reopened ${accession}; it is still rejected: ${result.rejection?.message ?? "unknown reason"}.`);
          break;
        case "deleted":
          console.log(`Reopened ${accession}; the document now answers ${result.status} and is recorded as deleted.`);
          break;
        default:
          console.warn(`Reopened ${accession}; the refetch failed: ${result.error.message}`);
          console.warn("The cursor is rewound, so the next ingest offers it again.");
      }
    }
  }
} catch (err) {
  console.error("Retry failed:", err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
