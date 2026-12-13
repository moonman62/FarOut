// The notice report is read by geometry because pdfjs hands back positioned runs. The fixture is the
// real 2026-12-11 metals report, so the parser is graded against the exchange's own layout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractPdfText } from "../src/document-text.js";
import { parseNoticePages, sectionKey } from "../src/notices.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/comex/MetalsIssuesAndStopsReport.pdf", import.meta.url));

let cached = null;
async function fixturePages() {
  cached ??= (await extractPdfText(readFileSync(FIXTURE))).pages;
  return cached;
}

const item = (x, y, text) => ({ x, y, text });
const page = (...rows) => ({
  items: rows.flatMap(([y, cells]) => cells.map(([x, text]) => item(x, y, text)))
});

test("the real report parses to its three tracked contracts and their totals", async () => {
  const result = parseNoticePages(await fixturePages());
  assert.equal(result.ok, true);
  assert.equal(result.document.business_date, "2026-12-11");
  const byContract = new Map(result.document.rows.map((row) => [row.contract, row]));
  assert.deepEqual([...byContract.keys()].sort(), ["GCZ26", "HGZ26", "SIZ26"]);
  assert.equal(byContract.get("GCZ26").notices, 8);
  assert.equal(byContract.get("GCZ26").month_to_date, 19219);
  assert.equal(byContract.get("HGZ26").notices, 619);
  assert.equal(byContract.get("HGZ26").delivery_date, "2026-12-15");
  assert.equal(byContract.get("GCZ26").settlement, 3720.6);
});

test("micro contracts and untracked metals are listed, not folded into the metal", async () => {
  const result = parseNoticePages(await fixturePages());
  const names = result.document.untracked.map((row) => row.contract);
  assert.ok(names.some((name) => name.includes("MICRO SILVER")));
  assert.ok(names.some((name) => name.includes("PALLADIUM")));
  assert.equal(result.document.rows.filter((row) => row.contract === "SIZ26").length, 1);
});

test("a micro section is keyed out of the metal", () => {
  assert.deepEqual(sectionKey("DECEMBER 2026 MICRO SILVER FUTURES"), { root: null, month: null });
  assert.deepEqual(sectionKey("DECEMBER 2026 COMEX 100 GOLD FUTURES"), { root: "GC", month: "Z26" });
  assert.deepEqual(sectionKey("MARCH 2027 COMEX 5000 SILVER FUTURES"), { root: "SI", month: "H27" });
});

test("a section without a total row rejects the document and names the section", () => {
  const pages = [page(
    [500, [[36, "BUSINESS DATE: 12/11/2026"]]],
    [460, [[36, "CONTRACT:"], [108, "DECEMBER 2026 COMEX 100 GOLD FUTURES"]]],
    [450, [[36, "SETTLEMENT: 3,720.60 USD"]]]
  )];
  const result = parseNoticePages(pages);
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "section_without_total");
  assert.match(result.rejection.message, /GOLD/);
});

test("a report without a business date rejects; a dated report with no section is an empty day", () => {
  assert.equal(parseNoticePages([page([460, [[36, "CONTRACT:"], [108, "DECEMBER 2026 COMEX 100 GOLD FUTURES"]]])]).rejection.code, "no_business_date");
  assert.equal(parseNoticePages([]).rejection.code, "no_business_date");
  const empty = parseNoticePages([page([500, [[36, "BUSINESS DATE: 12/11/2026"]]])]);
  assert.equal(empty.ok, true);
  assert.equal(empty.document.empty, true);
  assert.equal(empty.document.business_date, "2026-12-11");
});

test("unmatched notices are readable: issued above stopped", () => {
  const pages = [page(
    [500, [[36, "BUSINESS DATE: 12/11/2026"]]],
    [460, [[36, "CONTRACT:"], [108, "DECEMBER 2026 COMEX 100 GOLD FUTURES"]]],
    [450, [[36, "INTENT DATE: 12/11/2026"], [310, "DELIVERY DATE: 12/15/2026"]]],
    [400, [[36, "092"], [344, "10"], [407, "6"]]],
    [380, [[171, "TOTAL:"], [344, "10"], [407, "6"]]]
  )];
  const result = parseNoticePages(pages);
  assert.equal(result.ok, true);
  assert.equal(result.document.rows[0].notices, 10);
  assert.equal(result.document.rows[0].stopped, 6);
});
