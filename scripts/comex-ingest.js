// One futures pass against the live desk, for when the nightly guard is closed (a weekend, a holiday)
// and the exchange's Friday reports still need reading. It runs only the two COMEX sources through the
// ordinary intake seam: same fetch, same parser, same store, same cursors.
//
//   pnpm comex:ingest

import { openDb } from "../src/db.js";
import { DB_PATH, MODE } from "../src/config.js";
import { intakeCandidate } from "../src/intake.js";
import { getSource } from "../src/sources/index.js";
import { countOutcome } from "../src/outcome.js";

const SOURCES = ["comex-registrar", "comex-notices"];
const now = new Date();
const at = now.toISOString();
const db = openDb(DB_PATH, { mode: MODE });
const report = { filings_fetched: 0, signals_stored: 0, rejects: 0, needs_ocr: 0, deletions: 0 };

try {
  for (const id of SOURCES) {
    const source = getSource(id);
    if (!source) throw new Error(`No source registered as "${id}".`);
    const plan = await source.discover({ mode: "nightly", cursorFor: (subject) => null, now });
    console.log(`${id}: ${plan.polled} candidate(s)`);
    for (const subject of plan.subjects) {
      for (const group of subject.groups) {
        for (const candidate of group.candidates) {
          const result = await intakeCandidate({ db, source, at, runId: null, alerts: false }, candidate);
          countOutcome(report, result);
          const why = result.error?.message ? ` — ${result.error.message}` : "";
          console.log(`  ${candidate.external_id}: ${result.outcome}${why}`);
        }
      }
    }
  }
  console.log(`fetched ${report.filings_fetched}, signals ${report.signals_stored}, rejects ${report.rejects}`);
} finally {
  db.close();
}
