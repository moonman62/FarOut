// OCR: word geometry, tool discovery, and the parse fallback that keeps a scan honest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { itemsFromTsv, ocrTools, findTool } from "../src/ocr.js";
import { parse } from "../src/sources/house-ptr.js";

// tesseract TSV: level, page, block, par, line, word, left, top, width, height, conf, text
const row = (page, line, left, width, text, conf = 90) =>
  ["5", page, "1", "1", String(line), "1", String(left), "100", String(width), "20", String(conf), text].join("\t");
const TSV = ["1\t1\t0\t0\t0\t0\t0\t0\t0\t0\t-1\t", row(1, 1, 100, 60, "ASSET", 95), row(1, 1, 400, 80, "DATE", 88), row(1, 2, 120, 100, "GOLD", 70)].join("\n");

test("words become positioned items, one per word, with y flipped", () => {
  const pages = itemsFromTsv(TSV);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].ocr, true);
  assert.deepEqual(pages[0].items.map((item) => item.text), ["ASSET", "DATE", "GOLD"]);
  assert.equal(pages[0].items[0].y, -120, "tesseract's downward y is negated into pdfjs's upward one");
  assert.equal(pages[0].items[1].x, 400);
});

test("a header row with no word cells is skipped", () => {
  assert.equal(itemsFromTsv("1\t1\t0\t0\t0\t0\t0\t0\t0\t0\t-1\t\n").length, 0);
  assert.equal(itemsFromTsv("").length, 0);
});

test("tool discovery names a missing tool, and finds an installed one outside PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-tools-"));
  assert.equal(findTool("definitely-not-a-tool", { path: dir, packages: dir }), null);
  // The installer publishes no alias, so discovery has to reach the Program Files copy.
  const installed = findTool("tesseract", { path: dir, packages: dir });
  assert.ok(installed === null || installed.toLowerCase().endsWith("tesseract.exe"));
  assert.equal(ocrTools({ path: dir }).ok, installed !== null, "tesseract alone is not enough: pdftoppm must resolve too");
});

test("a scan with no reachable OCR stays needs_ocr with the reason", async () => {
  const bytes = Buffer.from("%PDF-1.4");
  const result = await parse(bytes, { external_id: "20012345" }, {
    extractText: async () => ({ pages: [{ items: [] }] }),
    ocr: async () => { const err = new Error("OCR needs tesseract and pdftoppm; missing tesseract."); err.code = "ocr_unavailable"; throw err; }
  });
  assert.equal(result.needsOcr, true);
  assert.equal(result.rejection.code, "needs_ocr");
  assert.match(result.rejection.message, /missing tesseract/);
});

test("an OCR that reads nothing is a typed reason, not a silent rejection", async () => {
  const result = await parse(Buffer.from("%PDF-1.4"), { external_id: "20012345" }, {
    extractText: async () => ({ pages: [{ items: [] }] }),
    ocr: async () => ({ pages: [{ items: [{ x: 10, y: -10, text: "nothing useful" }], ocr: true }], confidence: 61 })
  });
  assert.equal(result.needsOcr, true);
  assert.equal(result.rejection.code, "ocr_no_rows");
  assert.match(result.rejection.message, /confidence 61/);
});

test("a readable electronic document is never sent to OCR", async () => {
  let called = false;
  const bytes = readFileSync(fileURLToPath(new URL("./fixtures/house/ptr-normal.pdf", import.meta.url)));
  const result = await parse(bytes, { external_id: "20012345" }, {
    ocr: async () => { called = true; throw new Error("should not run"); }
  });
  assert.equal(result.ok, true, "the electronic report parses from its own text layer");
  assert.equal(called, false);
});
