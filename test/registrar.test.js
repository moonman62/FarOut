// The registrar parser is graded against the three real workbooks: gold, silver and copper.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readXlsSheets } from "../src/xls.js";
import { parseStockSheets } from "../src/registrar.js";

const FIXTURES = { GC: "Gold_Stocks.xls", SI: "Silver_Stocks.xls", HG: "Copper_Stocks.xls" };
const sheetsOf = (root) => readXlsSheets(readFileSync(fileURLToPath(new URL(`./fixtures/comex/${FIXTURES[root]}`, import.meta.url))));

for (const [root, metal] of [["GC", "GOLD"], ["SI", "SILVER"], ["HG", "COPPER"]]) {
  test(`the real ${metal} report yields its activity date, metal and registered total`, () => {
    const result = parseStockSheets(sheetsOf(root), { expected: root });
    assert.equal(result.ok, true);
    assert.equal(result.document.root, root);
    assert.equal(result.document.activity_date, "2026-12-10");
    assert.equal(result.document.report_date, "2026-12-11");
    assert.match(result.document.contract, new RegExp(`^${root}[A-Z]\\d{2}$`));
    assert.ok(result.document.registered > 0);
    assert.ok(result.document.withdrawn >= 0);
  });
}

test("a workbook filed under the wrong metal rejects", () => {
  const result = parseStockSheets(sheetsOf("GC"), { expected: "SI" });
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "wrong_metal");
});

test("an empty workbook, a missing metal and a missing total each reject named", () => {
  assert.equal(parseStockSheets([]).rejection.code, "empty_workbook");
  assert.equal(parseStockSheets([{ rows: [["", ""]] }]).rejection.code, "no_metal");
  const noTotals = parseStockSheets([{ rows: [
    ["GOLD"], ["Report Date: 12/11/2026"], ["Activity Date: 12/10/2026"]
  ] }]);
  assert.equal(noTotals.rejection.code, "no_totals");
});

test("a report without dates rejects", () => {
  const noDates = parseStockSheets([{ rows: [["GOLD"], ["TOTAL REGISTERED", "", "", "", 0, "", "", 5]] }]);
  assert.equal(noDates.rejection.code, "no_dates");
});

test("a totals row without a registered figure rejects", () => {
  const rows = [["GOLD"], ["Report Date: 12/11/2026"], ["Activity Date: 12/10/2026"], ["TOTAL REGISTERED", "", "", "", 12]];
  assert.equal(parseStockSheets([{ rows }]).rejection.code, "no_registered_total");
});

test("a report for another day is accepted and says so", () => {
  const result = parseStockSheets(sheetsOf("GC"), { expected: "GC", day: "2026-12-11" });
  assert.equal(result.ok, true);
  assert.equal(result.document.matches_expected, false);
  assert.equal(parseStockSheets(sheetsOf("GC"), { expected: "GC", day: "2026-12-10" }).document.matches_expected, true);
});
