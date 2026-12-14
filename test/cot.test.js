// The archive parser: quote-aware CSV, exact market matching, and only weeks past the stored cursor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readZipEntry } from "../src/zip.js";
import { parseDisagg, splitCsv } from "../src/cot.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/cot/f_year.zip", import.meta.url));
const TEXT = readZipEntry(readFileSync(FIXTURE), ".txt").bytes.toString("utf8");

test("a quoted field keeps its commas and doubled quotes", () => {
  assert.deepEqual(splitCsv('"GOLD - COMMODITY EXCHANGE, INC.","a ""quoted"" value",3'), [
    "GOLD - COMMODITY EXCHANGE, INC.", 'a "quoted" value', "3"
  ]);
});

test("the archived weeks parse to the three tracked roots with all three categories", () => {
  const result = parseDisagg(TEXT);
  assert.equal(result.ok, true);
  assert.deepEqual([...new Set(result.document.rows.map((row) => row.root))].sort(), ["GC", "HG", "SI"]);
  assert.deepEqual([...new Set(result.document.rows.map((row) => row.report_date))].sort(),
    ["2026-11-24", "2026-12-01", "2026-12-08"]);
  const gold = result.document.rows.find((row) => row.root === "GC");
  assert.deepEqual(Object.keys(gold.categories).sort(), ["m_money", "prod_merc", "swap"]);
  assert.ok(gold.oi > 0);
  assert.equal(gold.units, "(CONTRACTS OF 100 TROY OUNCES)");
});

test("a stored week is not returned again", () => {
  const result = parseDisagg(TEXT, { latestFor: (root) => (root === "GC" ? "2026-12-01" : null) });
  assert.equal(result.document.rows.some((row) => row.root === "GC" && row.report_date <= "2026-12-01"), false);
  assert.ok(result.document.rows.some((row) => row.root === "SI"));
});

test("an untracked market is named rather than dropped", () => {
  const result = parseDisagg(TEXT);
  assert.ok(result.document.untracked.some((name) => name.startsWith("PLATINUM")));
});

test("a header missing a column rejects by name", () => {
  const header = TEXT.split(/\r?\n/)[0].split(",").filter((name) => name !== "\"Open_Interest_All\"").join(",");
  const result = parseDisagg(`${header}\r\n"x"\r\n`);
  assert.equal(result.rejection.code, "unexpected_header");
  assert.match(result.rejection.message, /Open_Interest_All/);
});

test("an empty archive rejects", () => {
  assert.equal(parseDisagg("").rejection.code, "empty_archive");
});
