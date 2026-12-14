// Read-only go-live doctor. Fails on hard gaps; reports soft coverage. Every statement it needs comes
// from `repo.doctorFacts`, so this file holds none of its own.
import { existsSync } from "node:fs";
import { openDb } from "../src/db.js";
import { DB_PATH, MODE } from "../src/config.js";
import { doctorFacts } from "../src/repo.js";
import { ocrTools } from "../src/ocr.js";

const hard = [];
const warn = [];

if (!existsSync(DB_PATH)) {
  console.error(`No live database at ${DB_PATH}.`);
  process.exit(1);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  const facts = doctorFacts(db);
  if (MODE !== "live") warn.push(`mode is ${MODE}, not live`);
  if (facts.active < 400) hard.push(`active universe is ${facts.active}, expected at least 400`);
  if (facts.aliases === 0) hard.push("ticker_aliases is empty; run pnpm universe");
  if (facts.structural && facts.undated) hard.push(`${facts.undated} positioning signals have no publication date`);

  const coverage = facts.active ? Math.round((facts.floated / facts.active) * 100) : 0;
  if (coverage < 80) warn.push(`float coverage ${coverage}% (run pnpm floats)`);
  if (facts.queued) warn.push(`${facts.queued} unresolved filers queued`);

  // The futures desk. A contract without a first notice day cannot gate its notice kinds, and a
  // stale registered series means the supply side has stopped reporting.
  const health = facts.contracts;
  if (health.contracts.length) {
    const undated = health.contracts.filter((row) => !row.contract_first_notice_day);
    if (undated.length) hard.push(`${undated.length} contracts have no first notice day`);
    const malformed = health.contracts.filter((row) => row.contract_first_notice_day
      && !/^\d{4}-\d{2}-\d{2}$/.test(row.contract_first_notice_day));
    if (malformed.length) hard.push(`${malformed.length} contracts have a non-ISO first notice day`);

    const stranded = health.contracts.filter((row) => !health.stocked.has(row.contract_root));
    if (stranded.length) warn.push(`${stranded.length} contracts belong to a root with no registered stock`);

    const today = new Date().toISOString().slice(0, 10);
    for (const root of health.newestByRoot) {
      const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${root.d}T00:00:00Z`)) / 86_400_000);
      if (age > 4) warn.push(`registered ${root.root} series is ${age} days old`);
    }
    // Stock without paper interest is a cover nobody can compute; name it rather than showing a number.
    for (const root of health.newestOi) {
      const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${root.d}T00:00:00Z`)) / 86_400_000);
      if (age > 10) warn.push(`open interest for ${root.root} is ${age} days old (the report is weekly)`);
    }
    const unpriced = [...health.stocked].filter((root) => !health.priced.has(root));
    // A reported cover with no open interest behind it is a number nobody can divide.
    if (unpriced.length) hard.push(`${unpriced.length} root(s) have registered stock and no open interest`);
    console.log(`contracts ${health.contracts.length}, ${unpriced.length} root(s) without paper interest`);
  }

  if (health.newestReport) console.log(`cohort report ${health.newestReport}, ${health.marketsSeen.length} market(s) seen`);
  if (facts.scans) {
    console.log(`scans waiting for OCR ${facts.scans}${ocrTools().ok ? "" : " (no OCR tools installed)"}`);
  }

  const last = facts.lastRun;
  console.log(`universe ${facts.active} active, aliases ${facts.aliases}, floats ${coverage}%, unresolved ${facts.queued}`);
  console.log(`last run ${last ? `${last.status} ${last.started_at}` : "never"}`);
} finally {
  db.close();
}

for (const line of warn) console.warn(`warn: ${line}`);
for (const line of hard) console.error(`fail: ${line}`);
if (hard.length) process.exit(1);
console.log("doctor passed");
