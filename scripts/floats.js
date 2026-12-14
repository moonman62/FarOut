// Refresh the SEC shares-outstanding float proxy for active universe names.
//
//   pnpm floats [--limit N] [--force]
//
// One `data.sec.gov` company-concept read per stale CIK, paced by the SEC transport and cached on the
// issuer with its fetched date. A name refreshed inside 30 days is skipped, so a rerun resumes an
// interrupted pass; `--limit` stops early on purpose. A missing or malformed concept stays unknown
// and is retried next run. `--force` ignores the 30-day window.
//
// This count is a proxy, not a true free float: it is the cover-page share count and includes
// restricted and insider shares. A signal that uses it says so.

import { DB_PATH, MODE } from "../src/config.js";
import { openDb } from "../src/db.js";
import { FLOAT_PROXY_LABEL, FLOAT_REFRESH_DAYS, refreshFloats } from "../src/floats.js";
import { staleFloatTargets } from "../src/repo.js";
import { createSecTransport } from "../src/sec.js";

const args = process.argv.slice(2);
const limitIndex = args.indexOf("--limit");
const limit = limitIndex >= 0 ? Number(args[limitIndex + 1]) : null;
const force = args.includes("--force");

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: pnpm floats [--limit N] [--force]");
  console.log(`Fetches ${FLOAT_PROXY_LABEL} for active CIKs, paced and cached for ${FLOAT_REFRESH_DAYS} days.`);
  process.exit(0);
}
if (limitIndex >= 0 && (!Number.isInteger(limit) || limit < 1)) {
  console.error("--limit needs a positive whole number.");
  process.exit(1);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  if (MODE !== "live") console.log(`Running against the demo database (${DB_PATH}); the proxy is a live-desk input.`);
  const now = new Date();
  const stale = staleFloatTargets(db, { now, refreshDays: force ? 0 : FLOAT_REFRESH_DAYS }).length;
  if (!stale) {
    console.log("Every active issuer has a float proxy younger than 30 days; nothing to do.");
  } else {
    const report = await refreshFloats(db, {
      transport: createSecTransport(),
      now,
      limit,
      refreshDays: force ? 0 : FLOAT_REFRESH_DAYS
    });
    console.log(`Float proxy: requested ${report.requested} · fetched ${report.fetched} · deferred ${report.deferred}`
      + ` · missing ${report.missing} · malformed ${report.malformed} · failed ${report.failed}`);
    for (const row of report.results) {
      if (row.state === "fetched") continue;
      console.log(`  ${row.state} ${row.ticker}${row.error ? ` (${row.error})` : ""}`);
    }
    if (report.deferred) console.log(`Rerun \`pnpm floats\` to continue the ${report.deferred} deferred name(s).`);
    if (report.failed) process.exitCode = 1;
  }
} catch (err) {
  console.error("Float refresh failed:", err.message);
  process.exitCode = 1;
} finally {
  db.close();
}
