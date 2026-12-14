// The House PTR document seam and its parser. Fixtures are real, recorded PDFs, so the suite is
// offline: the document-text seam turns bytes into positioned text items with the real pdfjs legacy
// extractor, and the parser turns items into typed rows or a typed rejection. The scanner test
// asserts the refusal to invent rows when a scan has no text layer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractPdfText } from "../src/document-text.js";
import { parseMemberData } from "../src/house.js";
import { parsePtrPages } from "../src/house-ptr.js";
import { getSource } from "../src/sources/index.js";

const SOURCE = "house-ptr";
const fixture = (name) => readFileSync(new URL(`./fixtures/house/${name}`, import.meta.url));

const NORMAL = fixture("ptr-normal.pdf");
const DERIVATIVES = fixture("ptr-derivatives.pdf");
const AMENDMENT = fixture("ptr-amendment.pdf");
const SCAN = fixture("ptr-scan.pdf");
const ENCRYPTED = fixture("ptr-encrypted.pdf");
const MALFORMED = fixture("ptr-malformed.pdf");

const source = () => getSource(SOURCE);

/** The parser only needs items; this is the extractor seam, faked to keep layout cases synthetic. */
const fakeExtractor = (pages) => () => ({ pages });

function candidate(docId, over = {}) {
  return {
    source_id: SOURCE,
    external_id: docId,
    subject: `2026-${docId[0]}`,
    doc_id: docId,
    year: "2026",
    form: "P",
    accepted_at: "2026-12-10T00:00:00.000Z",
    filing_date: "2026-12-10",
    state_dst: "AR02",
    member: { bioguide_id: "H001072", name: "James French Hill", state: "AR", district: "02" },
    ...over
  };
}

const textOf = async (bytes) => {
  const { pages } = await extractPdfText(bytes);
  return pages;
};

test("the document-text seam returns positioned text for an electronic PTR", async () => {
  const { pages } = await extractPdfText(NORMAL);
  assert.equal(pages.length, 1);
  const lines = pages[0].items.map((item) => item.text);
  assert.ok(lines.some((line) => /Name:/.test(line)));
  assert.ok(lines.some((line) => /HILL 1998 TRUST/.test(line)), "the SOURCE OF value is extractable");
  assert.ok(pages[0].items.every((item) => Number.isFinite(item.x) && Number.isFinite(item.y)));
});

const OCR_OFF = async () => {
  const err = new Error("OCR needs tesseract and pdftoppm; missing tesseract.");
  err.code = "ocr_unavailable";
  throw err;
};

test("a report with no text layer is typed needs_ocr, not an empty parse", async () => {
  const result = await source().parse(SCAN, candidate("9116257", { state_dst: "TN01" }), { ocr: OCR_OFF });
  assert.equal(result.ok, false);
  assert.equal(result.needsOcr, true);
  assert.equal(result.rejection.code, "needs_ocr");
  assert.match(result.rejection.message, /tesseract/);
});

test("a password-protected PDF rejects typed", async () => {
  const result = await source().parse(ENCRYPTED, candidate("20035807"));
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "encrypted_pdf");
  assert.equal(result.needsOcr, undefined);
});

test("a malformed PDF, a missing document and empty bytes all reject typed", async () => {
  const malformed = await source().parse(MALFORMED, candidate("20035807"));
  assert.equal(malformed.ok, false);
  assert.equal(malformed.rejection.code, "malformed_pdf");

  const empty = await source().parse(Buffer.alloc(0), candidate("20035807"));
  assert.equal(empty.ok, false);
  assert.equal(empty.rejection.code, "empty_document");
});

test("an electronic PTR parses one row with asset, type, date, band and a self owner", async () => {
  const result = await source().parse(NORMAL, candidate("20035807"));
  assert.equal(result.ok, true, JSON.stringify(result.rejection));
  const document = result.document;

  assert.equal(document.doc_id, "20035807");
  assert.equal(document.filings, "New");
  assert.equal(document.amended, false);
  assert.deepEqual(document.filer, { name: "James French Hill", last: "Hill", first: "James French", suffix: null, state_district: "AR02" });
  assert.equal(document.rows.length, 1);

  const [row] = document.rows;
  assert.equal(row.row_index, 0);
  assert.equal(row.external_id, "20035807|0", "the row identity is the DocID plus its index");
  assert.equal(row.accession, "20035807");
  assert.equal(row.asset, "JBG SMITH Properties Common Shares (JBGS) [ST]");
  assert.equal(row.ticker, "JBGS");
  assert.equal(row.cusip, null);
  assert.equal(row.asset_type, "ST");
  assert.equal(row.transaction_type, "S");
  assert.equal(row.partial, false);
  assert.equal(row.direction, "bearish");
  assert.equal(row.kind, "committee_adjacent_sell");
  assert.equal(row.trade_date, "2026-11-09");
  assert.equal(row.notification_date, "2026-11-09");
  assert.equal(row.owner, "");
  assert.equal(row.relationship, "self");
  assert.equal(row.amount_text, "$1,001 - $15,000");
  assert.equal(row.amount_low, 1001);
  assert.equal(row.amount_high, 15000);
  assert.equal(row.exact_amount, false);
  assert.equal(row.source_of, "HILL 1998 TRUST");
  assert.equal(row.description, "FULL-LIQUIDATION.");
});

test("spouse rows, options, exact amounts and exercise rows all survive parsing", async () => {
  const result = await source().parse(DERIVATIVES, candidate("20033725", { state_dst: "CA11" }));
  assert.equal(result.ok, true, JSON.stringify(result.rejection));
  const { rows } = result.document;

  assert.ok(rows.length >= 15, "the fixture is multi-page and row-dense");
  assert.ok(rows.some((row) => row.asset_type === "OP"), "derivative assets are kept, typed");
  assert.ok(rows.some((row) => row.transaction_type === "E"), "exercise rows are kept");
  assert.ok(rows.every((row) => row.relationship === "spouse"));
  assert.ok(rows.every((row) => row.direction === "bullish" || row.direction === "bearish" || row.direction === "neutral"));

  const spinoff = rows.find((row) => row.exact_amount);
  assert.ok(spinoff, "an exact printed amount is not forced into a band");
  assert.equal(spinoff.amount_text, "$15.00");
  assert.equal(spinoff.amount_low, 15);
  assert.equal(spinoff.amount_high, 15);
  assert.equal(spinoff.transaction_type, "E");

  assert.deepEqual(rows.map((row) => row.row_index), rows.map((_, index) => index), "row indexes are dense and ordered");
  assert.equal(new Set(rows.map((row) => row.external_id)).size, rows.length);
});

test("the FILINGS field is read from the PDF, and Amended sets the flag", async () => {
  const result = await source().parse(AMENDMENT, candidate("20033759", { state_dst: "NC07" }));
  assert.equal(result.ok, true, JSON.stringify(result.rejection));
  assert.equal(result.document.filings, "Amended");
  assert.equal(result.document.amended, true);
  assert.equal(result.document.rows.length, 1);
});

test("a text layer with a table header but no rows rejects typed", async () => {
  const headerOnly = {
    pages: [{
      items: [
        { x: 25, y: 503, text: "ID" },
        { x: 65, y: 503, text: "Owner" },
        { x: 104, y: 503, text: "Asset" },
        { x: 262, y: 503, text: "Transaction" },
        { x: 326, y: 503, text: "Date" },
        { x: 381, y: 503, text: "Notification" },
        { x: 446, y: 503, text: "Amount" },
        { x: 21, y: 600, text: "Name:" },
        { x: 99, y: 600, text: "Hon. Nancy Pelosi" },
        { x: 21, y: 580, text: "State/District:" },
        { x: 99, y: 580, text: "CA11" }
      ]
    }]
  };
  const result = await source().parse(NORMAL, candidate("20034201"), { extractText: fakeExtractor(headerOnly.pages), ocr: OCR_OFF });
  assert.equal(result.ok, false);
  assert.equal(result.needsOcr, true);
});

test("the parser is independent of the extractor: synthetic items parse rows", async () => {
  const pages = [{
    items: [
      { x: 21, y: 600, text: "Name:" },
      { x: 99, y: 600, text: "Hon. Diana Harshbarger" },
      { x: 21, y: 580, text: "State/District:" },
      { x: 99, y: 580, text: "TN01" },
      { x: 25, y: 503, text: "ID" },
      { x: 65, y: 503, text: "Owner" },
      { x: 104, y: 503, text: "Asset" },
      { x: 262, y: 503, text: "Transaction" },
      { x: 326, y: 503, text: "Date" },
      { x: 381, y: 503, text: "Notification" },
      { x: 446, y: 503, text: "Amount" },
      { x: 524, y: 503, text: "Cap." },
      { x: 65, y: 459, text: "DC" },
      { x: 104, y: 459, text: "Acme Corp (ACME) [ST]" },
      { x: 262, y: 459, text: "P" },
      { x: 326, y: 459, text: "01/05/2026" },
      { x: 381, y: 459, text: "01/05/2026" },
      { x: 446, y: 459, text: "$1,001 -" },
      { x: 446, y: 448, text: "$15,000" },
      { x: 104, y: 431, text: "F      S     : New" },
      { x: 104, y: 418, text: "S         O : Acme Brokerage" },
      { x: 104, y: 405, text: "D          : Purchased shares." }
    ]
  }];
  const result = parsePtrPages(pages, { docId: "20000001" });
  assert.equal(result.ok, true);
  assert.equal(result.document.rows.length, 1);
  assert.equal(result.document.rows[0].relationship, "dependent");
  assert.equal(result.document.rows[0].amount_high, 15000);
});

test("the parser accepts the member list row shape for the fixture filers", async () => {
  const rows = parseMemberData(readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8"));
  assert.ok(rows.some((row) => row.bioguideId === "H001072" && row.lastName === "Hill"));
});



test("a printed suffix stays a suffix and the surname is the token before it", async () => {
  const { pagesFor } = await import("./fixtures/house/cases.js");
  const item = {
    filer: { first: "David", last: "Rouzer", state_district: "NC07" },
    asset: "Acme Corp (ACME) [ST]", type: "P", trade_date: "01/05/2026",
    amount: "$1,001 - $15,000", description: "Purchase."
  };
  const pages = pagesFor(item);
  const nameItem = pages[0].items.find((entry) => entry.text.startsWith("Hon."));
  nameItem.text = "Hon. David Rouzer Jr.";
  const result = await source().parse(NORMAL, candidate("20033759"), { extractText: fakeExtractor(pages) });
  assert.equal(result.ok, true, JSON.stringify(result.rejection));
  assert.equal(result.document.filer.last, "Rouzer");
  assert.equal(result.document.filer.first, "David");
  assert.equal(result.document.filer.suffix, "Jr");
});

test("a quoted nickname does not displace the surname", async () => {
  const { pagesFor } = await import("./fixtures/house/cases.js");
  const item = {
    filer: { first: "Charles J.", last: "Fleischmann", state_district: "TN03" },
    asset: "Acme Corp (ACME) [ST]", type: "P", trade_date: "01/05/2026",
    amount: "$1,001 - $15,000", description: "Purchase."
  };
  const pages = pagesFor(item);
  const nameItem = pages[0].items.find((entry) => entry.text.startsWith("Hon."));
  nameItem.text = 'Hon. Charles J. "Chuck" Fleischmann';
  const result = await source().parse(NORMAL, candidate("20040001"), { extractText: fakeExtractor(pages) });
  assert.equal(result.ok, true, JSON.stringify(result.rejection));
  assert.equal(result.document.filer.last, "Fleischmann");
  assert.equal(result.document.filer.first, 'Charles J. "Chuck"');
  assert.equal(result.document.filer.suffix, null);
});


