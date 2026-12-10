// Daily price cache command. Fetches one Yahoo chart file per active universe ticker, paced and
// cached. Delisted names are skipped; absent bars are recorded as unpriced days.
//
//   pnpm prices [--day YYYY-MM-DD] [--force]

import { DB_PATH, MODE } from "../src/config.js";
import { openDb } from "../src/db.js";
import { createYahooTransport, priceUniverse } from "../src/prices.js";
import { priceHealth } from "../src/repo.js";

const args = process.argv.slice(2);
const dayIndex = args.indexOf("--day");
const day = dayIndex >= 0 ? args[dayIndex + 1] : undefined;
const force = args.includes("--force");

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: pnpm prices [--day YYYY-MM-DD] [--force]");
  console.log("Caches daily Yahoo bars for the active universe; delisted names are skipped.");
  process.exit(0);
}
if (dayIndex >= 0 && !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) {
  console.error("--day needs a YYYY-MM-DD date.");
  process.exit(1);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  if (MODE !== "live") console.log(`Running against the demo database (${DB_PATH}); the cache is a live-desk input.`);
  const report = await priceUniverse(db, { transport: createYahooTransport(), day, force });
  const health = priceHealth(db);

  console.log(`Price day: ${report.d}`);
  console.log(`Active requested: ${report.requested} · priced: ${report.priced} · cached: ${report.cached} · unpriced: ${report.unpriced} · delisted skipped: ${report.skipped}`);
  for (const row of report.results.filter((r) => r.state === "unpriced" || r.state === "cached_unpriced")) {
    console.log(`  unpriced ${row.ticker}${row.reason ? ` (${row.reason})` : ""}`);
  }
  console.log(`Bars stored: ${health.bars} · unpriced days: ${health.unpriced_days} · last retrieval: ${health.last_retrieved_at ?? "never"}`);
  console.log(report.unpriced ? "Unpriced days are excluded from ledger values and stay visible; rerun with --force to retry." : "Price cache refreshed.");
} catch (err) {
  console.error("Price pass failed:", err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
