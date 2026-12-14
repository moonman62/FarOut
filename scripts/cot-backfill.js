// Fill the cohort history the percentile needs. The nightly reads the current year; a fresh desk has
// weeks of it, not years, and a percentile of twelve weeks is noise. This walks the prior year's Fridays
// through the same intake seam, one archive per year, until the observation floor is met.
//
//   pnpm cot:backfill [--years N] [--force]
//
// The archives are big and static, so a year already parsed costs nothing on a rerun: every week it
// holds is filtered out by the stored cursor before any row is written.

import { openDb } from "../src/db.js";
import { DB_PATH, COT_MIN_OBSERVATIONS, MODE } from "../src/config.js";
import { intakeCandidate } from "../src/intake.js";
import { getSource } from "../src/sources/index.js";
import { dueReport } from "../src/sources/cftc-cot.js";
import { countOutcome } from "../src/outcome.js";
import { cotObservationCount, latestCotReport } from "../src/repo.js";

const args = process.argv.slice(2);
const yearsIndex = args.indexOf("--years");
const years = yearsIndex >= 0 ? Number(args[yearsIndex + 1]) : 2;
const force = args.includes("--force");
if (!Number.isInteger(years) || years < 1) {
  console.error("--years needs a positive whole number.");
  process.exit(2);
}

const ROOTS = ["GC", "SI", "HG"];
const source = getSource("cftc-cot");
const db = openDb(DB_PATH, { mode: MODE });
const report = { filings_fetched: 0, signals_stored: 0, rejects: 0, needs_ocr: 0, deletions: 0 };

try {
  const today = new Date();
  for (let back = 1; back <= years; back++) {
    const year = today.getUTCFullYear() - back;
    const oldest = ROOTS.map((root) => latestCotReport(db, root)).filter(Boolean).sort()[0] ?? null;
    const stocked = ROOTS.map((root) => cotObservationCount(db, root));
    if (stocked.every((count) => count >= COT_MIN_OBSERVATIONS) && !force) {
      console.log(`${year}: every root is past the ${COT_MIN_OBSERVATIONS}-observation floor; stopping.`);
      break;
    }
    console.log(`${year}: history ${stocked.join("/")} against a floor of ${COT_MIN_OBSERVATIONS}${oldest ? `, newest stored ${oldest}` : ""}`);
    for (let day = `${year}-01-02`; day <= `${year}-12-31`;) {
      const { publication, as_of } = dueReport(new Date(`${day}T22:00:00Z`));
      if (publication.startsWith(String(year))) {
        const result = await intakeCandidate({ db, source, at: new Date().toISOString(), runId: null, alerts: false, refetchKnown: force }, {
          source_id: "cftc-cot", external_id: publication, subject: "publication", form: "CFTC-COT",
          accepted_at: `${publication}T20:30:00.000Z`, as_of, refetch: force
        });
        countOutcome(report, result);
        if (result.error) console.log(`  ${publication}: ${result.outcome} — ${result.error.message}`);
      }
      day = new Date(Date.parse(`${day}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    }
  }
  const after = ROOTS.map((root) => cotObservationCount(db, root));
  console.log(`history now ${after.join("/")} per root; signals ${report.signals_stored}, rejects ${report.rejects}`);
} finally {
  db.close();
}
