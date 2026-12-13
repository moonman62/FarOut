// Read-only OCC probe: one symbol, three paced requests, parse, report. No database, no cache.
// Run: pnpm occ:probe [SYMBOL]
//
// `probeOcc` is exported so the suite can drive it with a fake transport; the CLI below is the only
// thing that touches the network. The probe always passes `cacheDir: null`, so a run leaves the live
// OCC cache exactly as it found it.
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createOccTransport, fetch, occReportDay, parse } from "../src/sources/occ.js";

export async function probeOcc({
  symbol = "IBM",
  now = new Date(),
  transport = createOccTransport({ cacheDir: null }),
  log = console.log
} = {}) {
  const upper = String(symbol).toUpperCase();
  const reportDate = occReportDay(now);
  try {
    const item = {
      source_id: "occ-options",
      external_id: `${upper}-${reportDate}`,
      subject: upper,
      symbol: upper,
      report_date: reportDate,
      informed_at: reportDate,
      publication_date: new Date(now).toISOString().slice(0, 10)
    };
    const document = await fetch(transport, item);
    const parsed = await parse(document.bytes, item);
    if (!parsed.ok) {
      log(`occ probe typed: ${parsed.rejection.code} — ${parsed.rejection.message}`);
      return { ok: false, code: parsed.rejection.code, message: parsed.rejection.message };
    }
    const rows = parsed.document;
    log(
      `occ probe ok: ${upper} ${reportDate} — ${rows.call_volume} call / ${rows.put_volume} put, ` +
      `${rows.series_count} series, OI ${rows.call_open_interest} call / ${rows.put_open_interest} put, ` +
      "spot none (volume only)"
    );
    return { ok: true };
  } catch (err) {
    log(`occ probe failed: ${err.message}`);
    return { ok: false, message: err.message };
  }
}

const invokedDirectly = process.argv[1]
  && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  const result = await probeOcc({ symbol: process.argv[2] || "IBM" });
  if (!result.ok) process.exitCode = 1;
}
