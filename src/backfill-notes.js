// Operator notes for a calibration backfill: what ran, what it covered, and the biases a reader
// has to hold while interpreting the calibration. The file is rewritten per run; the static bias
// list is in src/calibration.js so the notes and the API report cannot drift apart.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Build the markdown body. Kept pure so the run only has to write it.
 *
 * @param {{at:string, window:{from:string,to:string}, report:object,
 *          calibrationNotes?:string[]}} facts
 */
export function buildBackfillNotes({ at, window, report, calibrationNotes = [] }) {
  const lines = [
    "# Backfill calibration notes",
    "",
    `Generated: ${at}`,
    `Window: ${window.from} to ${window.to}`,
    `Run: ${report.run_id ?? "unknown"} (${report.status})`,
    "",
    "Coverage:",
    "",
    `- Issuers walked: ${report.issuers_done} of ${report.issuers_total}`,
    `- Filings seen: ${report.filings_seen}`,
    `- Filings fetched: ${report.filings_fetched}`,
    `- Calibration signals stored: ${report.signals_stored}`,
    `- Rejected filings: ${report.rejects}`,
    `- Tolerated deletions on re-fetch: ${report.deletions}`,
    `- Signals priced / unpriced: ${report.priced} / ${report.unpriced}`,
    `- Evaluated / pending at the horizon: ${report.evaluated} / ${report.pending}`,
    "",
    "These signals are calibration only. No ledger pick or cohort is created; the forward record",
    "starts empty at go-live.",
    "",
    "## Biases and limits",
    ""
  ];
  for (const note of calibrationNotes) lines.push(`- ${note}`);
  lines.push("");
  return lines.join("\n");
}

/** Write the notes, creating the directory. Returns the path written. */
export function writeBackfillNotes(path, facts) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildBackfillNotes(facts), "utf8");
  return path;
}
