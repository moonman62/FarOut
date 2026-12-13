// Read-only COMEX probe: fetch the gold stock workbook and the metals notice report, parse both and
// print what the lens would see. No database and no raw file on disk.
//
//   pnpm comex:probe
//
// The transport is the live one, so the probe also tells you which route answered — `cme` or
// `archive`. On this machine it is usually the archive, because CME blocks the egress IP.

import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { COMEX_BASE, COMEX_DELIVERY_PATH, COMEX_NOTICE_FILE, COMEX_STOCK_FILES } from "../src/config.js";
import { fetchArtifact } from "../src/comex.js";
import { extractPdfText } from "../src/document-text.js";
import { parseNoticePages } from "../src/notices.js";
import { parseStockSheets } from "../src/registrar.js";
import { readXlsSheets } from "../src/xls.js";

const NOTICE_PATH = `${COMEX_DELIVERY_PATH}/${COMEX_NOTICE_FILE}`;

/** Run both probes, logging each step, and return `{ ok }`. */
export async function probeComex({ fetchArtifact: fetchImpl = fetchArtifact, log = console.log } = {}) {
  let ok = true;

  // One workbook per metal: the series is per metal, so a single sample would hide a broken one.
  for (const [root, file] of Object.entries(COMEX_STOCK_FILES)) {
    const path = `${COMEX_DELIVERY_PATH}/${file}`;
    try {
      const artifact = await fetchImpl(path);
      log(`stock ${root}: ${artifact.bytes.length} bytes via ${artifact.route}${artifact.snapshotDate ? ` (${artifact.snapshotDate})` : ""}`);
      const parsed = parseStockSheets(readXlsSheets(artifact.bytes), { expected: root });
      if (!parsed.ok) {
        log(`  rejected: ${parsed.rejection.code} — ${parsed.rejection.message}`);
        ok = false;
        continue;
      }
      const document = parsed.document;
      log(`  ${document.metal} as of ${document.activity_date}: ${document.registered} registered, `
        + `${document.withdrawn} withdrawn, contract ${document.contract}, report ${document.report_date}`);
      log("  cover unavailable: the reports carry no paper interest");
    } catch (err) {
      log(`stock ${root} fetch failed: ${err.message}`);
      ok = false;
    }
  }

  try {
    const artifact = await fetchImpl(NOTICE_PATH);
    log(`notices: ${artifact.bytes.length} bytes via ${artifact.route}${artifact.snapshotDate ? ` (${artifact.snapshotDate})` : ""}`);
    const parsed = parseNoticePages((await extractPdfText(artifact.bytes)).pages);
    if (!parsed.ok) {
      log(`notices rejected: ${parsed.rejection.code} — ${parsed.rejection.message}`);
      ok = false;
    } else {
      for (const row of parsed.document.rows) {
        const share = row.notices ? ((row.notices - row.stopped) / row.notices) * 100 : 0;
        log(`${parsed.document.business_date} ${row.contract}: ${row.notices} notice(s), ${row.stopped} stopped, `
          + `${share.toFixed(1)}% unmatched, delivery ${row.delivery_date}`);
      }
      for (const row of parsed.document.untracked) log(`untracked: ${row.contract} (${row.issued} issued)`);
    }
  } catch (err) {
    log(`notices fetch failed: ${err.message}`);
    ok = false;
  }

  log(ok ? "probe ok" : "probe finished with failures");
  log(`source pages: ${COMEX_BASE}${COMEX_DELIVERY_PATH}`);
  return { ok };
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  const result = await probeComex();
  if (!result.ok) process.exitCode = 1;
}
