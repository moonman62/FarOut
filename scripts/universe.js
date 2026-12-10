// Universe refresh command. Resolves the committed ticker file plus the watchlist
// to CIKs through the official SEC exchange file; marks vanished names delisted.
//
//   pnpm universe            apply
//   pnpm universe:dry        validate and report, write nothing
//   node scripts/universe.js --file path/to/tickers.txt [--dry-run]

import { DB_PATH, MODE, UNIVERSE_FILE_PATH } from "../src/config.js";
import { requireContact } from "../src/contact.js";
import { openDb } from "../src/db.js";
import { fetchExchangeFile, refreshUniverse } from "../src/universe.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const fileIndex = args.indexOf("--file");
const filePath = fileIndex >= 0 ? args[fileIndex + 1] : UNIVERSE_FILE_PATH;

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: pnpm universe [--dry-run] [--file <ticker-file>]");
  console.log("Resolves committed universe tickers and the watchlist to SEC CIKs.");
  process.exit(0);
}
if (fileIndex >= 0 && !filePath) {
  console.error("--file needs a path.");
  process.exit(1);
}

if (MODE !== "live") console.log(`Running against the demo database (${DB_PATH}); live is the intended target.`);
if (MODE === "live") {
  try {
    requireContact();
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
const db = openDb(DB_PATH, { mode: MODE });
try {
  const report = await refreshUniverse(db, { filePath, dryRun, transport: { exchangeFile: fetchExchangeFile } });

  console.log(`${dryRun ? "Dry run" : "Refresh"}: ${report.file}`);
  console.log(`Tickers in file: ${report.file_tickers} · from watchlist: ${report.watchlist_tickers} · resolved: ${report.resolved}`);
  if (report.unmatched.length) {
    console.log(`Unmatched (${report.unmatched.length}):`);
    for (const row of report.unmatched) console.log(`  ${row.ticker} (${row.source})`);
  }
  if (report.delisted.length) {
    console.log(`${dryRun ? "Would delist" : "Delisted"} (${report.delisted.length}):`);
    for (const row of report.delisted) console.log(`  ${row.ticker} (CIK ${row.cik})`);
  }
  if (dryRun) {
    console.log("Dry run: no rows or refresh timestamp were written.");
  } else {
    console.log(`Active universe: ${report.counts.active} · delisted: ${report.counts.delisted}`);
    console.log("Universe refreshed. Price and discovery passes should read active rows only.");
  }
} catch (err) {
  console.error("Universe refresh failed:", err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
