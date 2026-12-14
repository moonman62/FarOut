// Read the scans nobody can read. Refetches `needs_ocr` inbox rows and runs them through OCR, then the
// ordinary parser — the same seam the nightly uses, with the second attempt a scan was waiting for.
//
//   pnpm ocr [--limit N] [--dry-run] [--force]
//
// Two attempts is the budget: a document that fails twice is read by hand, and `--force` resets that.
// OCR needs `tesseract` and `pdftoppm`; without them every row stays where it is and the command says so.

import { DB_PATH, MODE, OCR_MAX_ATTEMPTS, RAW_DIR } from "../src/config.js";
import { openDb } from "../src/db.js";
import { ocrTools } from "../src/ocr.js";
import { retryFiling } from "../src/retry.js";
import { bumpOcrAttempts, dataMeta, inboxState, ocrQueue, resetOcrAttempts } from "../src/repo.js";
import { createHouseTransport } from "../src/house.js";
import { requireContact } from "../src/contact.js";

const args = process.argv.slice(2);
const limitIndex = args.indexOf("--limit");
const limit = limitIndex >= 0 ? Number(args[limitIndex + 1]) : 10;
const dryRun = args.includes("--dry-run");
const force = args.includes("--force");

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: pnpm ocr [--limit N] [--dry-run] [--force]");
  console.log(`Refetches up to N needs_ocr scans and OCRs them; gives up after ${OCR_MAX_ATTEMPTS} attempts.`);
  process.exit(0);
}
if (!Number.isInteger(limit) || limit < 1) {
  console.error("--limit needs a positive whole number.");
  process.exit(2);
}

const tools = ocrTools();
if (!tools.ok) {
  console.error(tools.message);
  console.error("Install both, then run again: winget install UB-Mannheim.TesseractOCR oschwartz10612.Poppler");
  process.exit(1);
}

const db = openDb(DB_PATH, { mode: MODE });
try {
  const meta = dataMeta(db);
  if (meta.demo) console.log(`Running against the demo database (${DB_PATH}); scans are a live-desk backlog.`);
  const scanned = ocrQueue(db, { limit, maxAttempts: force ? Number.MAX_SAFE_INTEGER : OCR_MAX_ATTEMPTS });

  if (!scanned.length) {
    console.log("No scan is waiting for OCR.");
  } else if (dryRun) {
    for (const row of scanned) console.log(`would OCR ${row.accession} (attempt ${row.attempts + 1})`);
    console.log(`${scanned.length} document(s) would be read.`);
  } else {
    requireContact();
    const at = new Date().toISOString();
    for (const row of scanned) {
      if (force) resetOcrAttempts(db, row.accession, "house-ptr");
      const result = await retryFiling(db, row.accession, {
        transports: { "house-ptr": createHouseTransport() }, at, rawDir: RAW_DIR, sourceId: "house-ptr"
      });
      // A skipped row never reached the scanner, so it costs no attempt.
      if (result.outcome !== "skipped") bumpOcrAttempts(db, row.accession, "house-ptr");
      const state = inboxState(db, row.accession, "house-ptr");
      const why = result.rejection?.message ?? result.error?.message ?? "";
      console.log(`${row.accession}: ${result.outcome}${state ? ` -> ${state}` : ""}${why ? ` (${why})` : ""}`);
    }
  }
} finally {
  db.close();
}
