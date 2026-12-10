// Read the success verdict, mechanically. No writes, no network.
//
//   pnpm ledger                 human summary plus the current verdict
//   pnpm ledger --json          the same as JSON for an agent
//
// The thresholds are the pre-registered ADR-0006 numbers. This is the unattended-path read the
// runbook names; ticket 09 later mirrors it on the Ledger page. `pnpm ingest` builds the ledger.

import { DB_PATH, MODE } from "../src/config.js";
import { openDb } from "../src/db.js";
import { ledgerMetrics } from "../src/ledger-run.js";
import { successRead } from "../src/ledger.js";
import { ledgerDayAxis } from "../src/repo.js";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: pnpm ledger [--json]");
  console.log("Reads the paper ledger's success verdict against the ADR-0006 thresholds. No writes.");
  process.exit(0);
}

const asJson = process.argv.includes("--json");
const db = openDb(DB_PATH, { mode: MODE });
try {
  const sessions = ledgerDayAxis(db).length;
  const metrics = ledgerMetrics(db);
  const read = successRead(metrics, { sessions });
  const five = metrics.cohorts[5];

  if (asJson) {
    console.log(JSON.stringify({ source: MODE, sessions, metrics, success_read: read }, null, 2));
  } else {
    if (MODE !== "live") console.log(`Reading the demo database (${DB_PATH}); the ledger is a live-desk record.`);
    console.log(`Ledger sessions: ${sessions} · read due in ${read.due_in} · kill in ${read.kill_in}`);
    console.log(`Rules: ${metrics.rules_version} · closed 5-day cohorts: ${five.n} (IC pairs ${five.ic_n})`);
    console.log(`Mean 5-day excess: ${(five.mean_excess * 100).toFixed(3)}% · hit rate: ${(five.hit_rate * 100).toFixed(1)}% · IC: ${five.ic == null ? "n/a" : five.ic.toFixed(3)}`);
    for (const check of read.checks) {
      console.log(`${check.pass ? "PASS" : "fail"}  ${check.label}  (${check.value == null ? "n/a" : check.value})`);
    }
    console.log(`Verdict: ${read.status} — ${read.verdict}. Kill clock: ${read.kill}.`);
  }
} catch (err) {
  console.error("Ledger read failed:", err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
