// Read-only OCC probe: one symbol, three paced requests, parse, report. No database, no cache.
// Run: pnpm occ:probe [SYMBOL]
import { createOccTransport, fetch, occReportDay, parse } from "../src/sources/occ.js";

const symbol = (process.argv[2] || "IBM").toUpperCase();
const reportDate = occReportDay(new Date());
const transport = createOccTransport({ cacheDir: null });

try {
  const item = {
    source_id: "occ-options",
    external_id: `${symbol}-${reportDate}`,
    subject: symbol,
    symbol,
    report_date: reportDate,
    informed_at: reportDate,
    publication_date: new Date().toISOString().slice(0, 10)
  };
  const document = await fetch(transport, item);
  const parsed = await parse(document.bytes, item);
  if (!parsed.ok) {
    console.log(`occ probe typed: ${parsed.rejection.code} — ${parsed.rejection.message}`);
    process.exitCode = 1;
  } else {
    const rows = parsed.document;
    console.log(
      `occ probe ok: ${symbol} ${reportDate} — ${rows.call_volume} call / ${rows.put_volume} put, ` +
      `${rows.series_count} series, OI ${rows.call_open_interest} call / ${rows.put_open_interest} put, ` +
      `spot none (volume only)`
    );
  }
} catch (err) {
  console.error(`occ probe failed: ${err.message}`);
  process.exitCode = 1;
}
