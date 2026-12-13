// Read-only go-live doctor. Fails on hard gaps; reports soft coverage.
import { existsSync } from "node:fs";
import { openDb } from "../src/db.js";
import { DB_PATH, MODE } from "../src/config.js";

const hard = [];
const warn = [];

if (!existsSync(DB_PATH)) {
  console.error(`No live database at ${DB_PATH}.`);
  process.exit(1);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  const count = (sql, ...args) => db.prepare(sql).get(...args).n;

  const active = count("SELECT COUNT(*) n FROM universe WHERE delisted_at IS NULL");
  if (MODE !== "live") warn.push(`mode is ${MODE}, not live`);
  if (active < 400) hard.push(`active universe is ${active}, expected at least 400`);

  const aliases = count("SELECT COUNT(*) n FROM ticker_aliases");
  if (aliases === 0) hard.push("ticker_aliases is empty; run pnpm universe");

  const structural = count("SELECT COUNT(*) n FROM signals WHERE lens = 'positioning'");
  const undated = count("SELECT COUNT(*) n FROM signals WHERE lens = 'positioning' AND COALESCE(publication_date,'') = ''");
  if (structural && undated) hard.push(`${undated} positioning signals have no publication date`);

  const floated = count("SELECT COUNT(*) n FROM issuers WHERE float_shares > 0 AND ticker IN (SELECT ticker FROM universe WHERE delisted_at IS NULL)");
  const coverage = active ? Math.round((floated / active) * 100) : 0;
  if (coverage < 80) warn.push(`float coverage ${coverage}% (run pnpm floats)`);

  const queued = count("SELECT COUNT(*) n FROM identity_queue");
  if (queued) warn.push(`${queued} unresolved filers queued`);

  const last = db.prepare("SELECT status, started_at FROM ingest_runs ORDER BY id DESC LIMIT 1").get();
  console.log(`universe ${active} active, aliases ${aliases}, floats ${coverage}%, unresolved ${queued}`);
  console.log(`last run ${last ? `${last.status} ${last.started_at}` : "never"}`);
} finally {
  db.close();
}

for (const line of warn) console.warn(`warn: ${line}`);
for (const line of hard) console.error(`fail: ${line}`);
if (hard.length) process.exit(1);
console.log("doctor passed");
