// Read-only House probe: one index request, one PTR, parse, report. No database, no writes.
import { createHouseTransport } from "../src/house.js";
import { parseHouseIndex } from "../src/house.js";
import { readZipEntry } from "../src/zip.js";
import { parse } from "../src/sources/house-ptr.js";

const year = new Date().getFullYear();
const transport = createHouseTransport();

try {
  const { bytes } = readZipEntry(await transport.indexZip(year), ".xml");
  const xml = bytes.toString("utf8");
  const rows = parseHouseIndex(xml).filter((row) => row.filingType === "P" && row.docId);
  if (!rows.length) throw new Error(`No P rows in the ${year} index.`);
  console.log(`index ok: ${rows.length} P rows`);

  const row = rows[0];
  const document = await transport.fetchDocument(year, row.docId);
  console.log(`document ok: ${row.docId}.pdf, ${document.bytes.length} bytes`);

  const item = { external_id: row.docId, doc_id: row.docId, year, state_dst: row.stateDst };
  const result = await parse(document.bytes, item, {});
  if (result.ok) {
    console.log(`parse ok: ${result.document.rows.length} rows, filer ${result.document.filer?.last ?? "?"}`);
  } else {
    console.log(`parse typed: ${result.code} — ${result.reason}`);
  }
} catch (err) {
  console.error(`house probe failed: ${err.message}`);
  process.exitCode = 1;
}


