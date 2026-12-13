// House PTR calibration backfill: annual index years inside the twelve-month window, candidate
// pages that resume at the unfinished page, typed scan/unresolved barriers that never abort the
// page, calibration marks dated by trade and filing, chunked history pricing before the store, and
// explicit unpriced expectations when a historical bar is missing. No ledger pick or cohort.
//
// The seam under test is `runBackfill` with a fake House transport, the same job the Form 4 suite
// drives, plus `priceSignalsFromCache` for the nightly re-pricing boundary. No network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { openDb } from "../src/db.js";
import { backfillWindow } from "../src/backfill.js";
import { priceSignalsFromCache } from "../src/prices.js";
import { runBackfill } from "../src/run-backfill.js";
import { getSource } from "../src/sources/index.js";

const OPEN = new Date("2026-12-10T22:00:00Z");
const AT = OPEN.toISOString();
const SOURCE = "house-ptr";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");
const PDF = {
  normal: readFileSync(new URL("./fixtures/house/ptr-normal.pdf", import.meta.url)),
  derivatives: readFileSync(new URL("./fixtures/house/ptr-derivatives.pdf", import.meta.url)),
  scan: readFileSync(new URL("./fixtures/house/ptr-scan.pdf", import.meta.url)),
  malformed: readFileSync(new URL("./fixtures/house/ptr-malformed.pdf", import.meta.url))
};

/* --------------------------------------------------------------- fixtures */

function zipOf(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.from(text, "utf8");
    const deflated = deflateRawSync(data);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(8, 10);
    record.writeUInt32LE(checksum, 16);
    record.writeUInt32LE(deflated.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt32LE(offset, 42);
    parts.push(local, nameBytes, deflated);
    central.push(record, nameBytes);
    offset += local.length + nameBytes.length + deflated.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

const row = ({ last, first, type = "P", stateDst = "CA11", date = "12/01/2026", docId, year }) => `
  <Member><Prefix>Hon.</Prefix><Last>${last}</Last><First>${first}</First><Suffix />
  <FilingType>${type}</FilingType><StateDst>${stateDst}</StateDst><Year>${year}</Year>
  <FilingDate>${date}</FilingDate><DocID>${docId}</DocID></Member>`;

const indexZip = (year, rows) => zipOf([[`${year}FD.xml`, `<?xml version="1.0"?>
<FinancialDisclosure>${rows.join("")}
</FinancialDisclosure>`]]);

const iso = (days) => new Date(OPEN.getTime() - days * 86_400_000).toISOString();
const day = (days) => iso(days).slice(0, 10);

/** A fake House transport that also serves Yahoo-shaped bars, with every call recorded. */
function fakeHouse({ indexes = {}, documents = {}, failDocument = null, failIndexYear = null } = {}) {
  const calls = { index: [], documents: [], prices: [] };
  return {
    calls,
    async indexZip(year) {
      calls.index.push(year);
      if (year === failIndexYear) throw Object.assign(new Error(`HTTP 503 for ${year}`), { status: 503 });
      return indexes[year] ?? indexZip(year, []);
    },
    async memberData() {
      return MEMBER_DATA;
    },
    async fetchDocument(year, docId) {
      calls.documents.push({ year, docId });
      if (failDocument && failDocument.has(docId)) {
        failDocument.delete(docId);
        throw Object.assign(new Error(`HTTP 500 for ${docId}`), { status: 500 });
      }
      const bytes = documents[docId];
      if (!bytes) throw Object.assign(new Error(`HTTP 404 for ${docId}`), { status: 404 });
      return { bytes, name: `${docId}.pdf`, url: `https://example.test/${year}/${docId}.pdf` };
    },
    async getDailyBars(ticker, span = {}) {
      calls.prices.push({ ticker, ...span });
      const bars = [];
      let value = 100;
      for (let d = span.from; d <= span.to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
        const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
        if (weekday !== 0 && weekday !== 6) bars.push({ d, close: value });
        value = Number((value * 1.001).toFixed(4));
      }
      return { ok: true, bars, events: [] };
    }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES('0000278166','CVCO','CVCO Inc','Nasdaq','committed',?,?)`).run(AT, AT);
  return db;
}

const context = (db, transport, { window, progress = {} } = {}) => ({
  db,
  transport,
  members: [],
  progressFor: (subject) => progress[subject] ?? null,
  window,
  now: OPEN,
  mode: "backfill"
});

const candidates = (plan) => plan.subjects.flatMap((subject) => subject.groups.flatMap((group) => group.candidates));

/* -------------------------------------------------------------- discovery */

test("backfill discovery walks only the window's index years, one subject per DocID class, paged", async () => {
  const db = liveDb();
  const documents = {};
  const inWindow = [];
  for (let n = 0; n < 55; n++) {
    const docId = `2003${String(4000 + n)}`;
    inWindow.push(row({ last: "Pelosi", first: "Nancy", date: "01/15/2026", docId, year: "2026" }));
    documents[docId] = PDF.normal;
  }
  const transport = fakeHouse({
    indexes: {
      2025: indexZip("2025", [
        row({ last: "Pelosi", first: "Nancy", date: "10/09/2025", docId: "20039999", year: "2025" }),
        row({ last: "Pelosi", first: "Nancy", date: "12/11/2025", docId: "20040000", year: "2025" })
      ]),
      2026: indexZip("2026", [...inWindow, row({ last: "Cole", first: "Tom", type: "A", docId: "10000001", year: "2026" })])
    }
  });
  try {
    const window = { from: "2025-10-10T22:00:00.000Z", to: AT };
    const plan = await getSource(SOURCE).discover(context(db, transport, {
      window, progress: { "2026-2": { pages_done: 1 } }
    }));

    assert.deepEqual(transport.calls.index, ["2025", "2026"], "both index years in the window, once each");
    const bySubject = new Map(plan.subjects.map((subject) => [subject.subject, subject]));
    assert.deepEqual([...bySubject.keys()].sort(), ["2025-2", "2026-2"]);
    assert.deepEqual(bySubject.get("2025-2").groups[0].candidates.map((c) => c.external_id), ["20040000"],
      "the pre-window 2025 row is skipped");
    assert.equal(bySubject.get("2026-2").groups.length, 1, "the unfinished class resumes at page 1");
    assert.deepEqual(bySubject.get("2026-2").groups.map((g) => g.pageIndex), [1]);
    assert.equal(candidates(plan).length, 26, "one 2025 row plus the 25 remaining 2026 P rows");
    assert.equal(plan.subjects.reduce((n, s) => n + s.groups.length, 0), 2);
  } finally {
    db.close();
  }
});

test("a resumed class starts at the unfinished page and a finished class costs no rows", async () => {
  const db = liveDb();
  const rows = [];
  for (let n = 0; n < 55; n++) rows.push(row({ last: "Pelosi", first: "Nancy", date: "01/15/2026", docId: `2003${4000 + n}`, year: "2026" }));
  const transport = fakeHouse({ indexes: { 2026: indexZip("2026", rows) } });
  try {
    const window = { from: "2025-12-10T00:00:00.000Z", to: AT };
    const plan = await getSource(SOURCE).discover(context(db, transport, {
      window, progress: { "2026-2": { pages_done: 1, finished_at: AT } }
    }));
    const subject = plan.subjects.find((item) => item.subject === "2026-2");
    assert.equal(subject.finished, true);
    assert.deepEqual(subject.groups, []);
  } finally {
    db.close();
  }
});

/* -------------------------------------------------------- calibration run */

test("a House backfill stores calibration rows dated by trade and filing, with chunked history priced before the store, and opens no ledger", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    documents: { "20035807": PDF.normal },
    indexes: {
      2025: indexZip("2025", [row({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/11/2025", docId: "20040000", year: "2025" })]),
      2026: indexZip("2026", [row({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/10/2026", docId: "20035807", year: "2026" })])
    }
  });
  // The 2025 row needs its own document; the same PDF prints James French Hill.
  transport.fetchDocument = (async (year, docId) => {
    transport.calls.documents.push({ year, docId });
    return { bytes: PDF.normal, name: `${docId}.pdf`, url: `https://example.test/${year}/${docId}.pdf` };
  });
  try {
    const report = await runBackfill(db, {
      transport, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, log: () => {}
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.equal(report.signals_stored, 2);

    const rows = db.prepare("SELECT * FROM signals ORDER BY id").all();
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.calibration, 1);
      assert.equal(row.calibration_run, report.run_id);
      assert.equal(row.informed_at, "2026-11-09", "the trade date stays the informed time");
      assert.match(row.observed_at, /^20(25|26)-12-\d\dT00:00:00\.000Z$/, "the filing date is the observed time");
      assert.equal(row.price_fallback, 1);
      assert.ok(row.price_usd > 0, "the trade-date close was cached before the store");
      assert.equal(row.price_usd, row.price_at_disclosure);
    }

    const span = transport.calls.prices.find((call) => call.ticker === "JBGS");
    assert.equal(span.from, "2026-10-30", "ten days of lead-in");
    assert.equal(span.to, "2026-12-10", "forty days after the trade, capped at now");
    assert.ok(transport.calls.prices.every((call) => {
      const width = (Date.parse(call.to) - Date.parse(call.from)) / 86_400_000 + 1;
      return width <= 90;
    }), "pricing is requested in chunks under the provider limit");

    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_books").get().n, 0);
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = '2026-2'").get().finished_at);
    assert.equal(db.prepare("SELECT status FROM backfill_runs").get().status, "ok");
  } finally {
    db.close();
  }
});

test("a missing historical bar is an explicit unpriced expectation the nightly pass does not re-price", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    documents: { "20035807": PDF.normal, "20040000": PDF.normal },
    indexes: {
      2025: indexZip("2025", [row({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/11/2025", docId: "20040000", year: "2025" })]),
      2026: indexZip("2026", [row({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/10/2026", docId: "20035807", year: "2026" })])
    }
  });
  transport.getDailyBars = async (ticker, span = {}) => {
    transport.calls.prices.push({ ticker, ...span });
    return { ok: true, bars: [], events: [] };
  };
  try {
    const report = await runBackfill(db, {
      transport, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, log: () => {}
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.equal(report.priced, 0);
    assert.equal(report.unpriced, 2, JSON.stringify(report.unpriced_expectations));
    assert.deepEqual(
      report.unpriced_expectations.map((e) => [e.ticker, e.d, e.reason]).sort(),
      [["JBGS", "2026-11-09", "absent_bar"], ["JBGS", "2026-11-09", "absent_bar"]]
    );
    assert.equal(db.prepare("SELECT reason FROM price_unpriced_days WHERE ticker = 'JBGS' AND d = '2026-11-09'").get().reason, "absent_bar");

    // A later nightly finds a bar for that day. The calibration row must keep its honest "unpriced"
    // evidence; a forward row is what the nightly pass re-prices.
    db.prepare("UPDATE price_unpriced_days SET reason = 'absent_bar'").run();
    db.prepare(`INSERT INTO price_bars(ticker, d, close, source, retrieved_at) VALUES('JBGS','2026-11-09',50,'yahoo',?)`).run(AT);
    db.prepare(`INSERT INTO signals(external_id, row_key, ticker, lens, kind, direction, title, detail, strength,
      informed_at, observed_at, source_kind, source_ref, source_url, source_id, excerpt, provenance_quality,
      crowding, price_at_disclosure, source, calibration, accession)
      VALUES('FORWARD-1','FORWARD-1','JBGS','insiders','open_market_buy','bullish','t','d',3,
      '2026-11-09','2026-12-10T00:00:00.000Z','x','x','https://example.test/x','x','x',0.5,0.1,0,'live',0,'FORWARD-1')`).run();

    const repriced = priceSignalsFromCache(db);
    assert.deepEqual(repriced.map((row) => row.ticker), ["JBGS"], "only the forward row");
    const calibration = db.prepare("SELECT price_usd FROM signals WHERE external_id = '20035807|0'").get();
    assert.equal(calibration.price_usd, null, "a calibration row is not silently re-priced");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM price_unpriced_days WHERE ticker = 'JBGS'").get().n, 1,
      "the calibration expectation stays visible");
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------------- resume */

test("an interrupted page resumes at the unfinished page and the completed page is not refetched", async () => {
  const db = liveDb();
  const rows = [];
  const documents = {};
  for (let n = 0; n < 35; n++) {
    const docId = `2004${String(5000 + n)}`;
    rows.push(row({ last: "Pelosi", first: "Nancy", date: "12/01/2026", docId, year: "2026" }));
    documents[docId] = PDF.normal;
  }
  const failing = new Set(["20045031"]); // the first row of page two
  const transport = fakeHouse({
    documents,
    failDocument: failing,
    indexes: {
      2025: indexZip("2025", [row({ last: "Pelosi", first: "Nancy", date: "12/11/2025", docId: "20040000", year: "2025" })]),
      2026: indexZip("2026", rows)
    }
  });
  try {
    const first = await runBackfill(db, {
      transport, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, log: () => {}
    });
    assert.equal(first.status, "partial");
    assert.equal(db.prepare("SELECT pages_done, finished_at FROM backfill_progress WHERE cik = '2026-2'").get().pages_done, 1);
    assert.equal(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = '2026-2'").get().finished_at, null);

    transport.calls.documents.length = 0;
    const second = await runBackfill(db, {
      transport, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, log: () => {}
    });
    assert.equal(second.status, "ok", JSON.stringify(second.errors));
    assert.deepEqual(transport.calls.documents.map((call) => call.docId),
      ["20045030", "20045031", "20045032", "20045033", "20045034"],
      "only the unfinished page two is walked again");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 35, "the page-one rows are not duplicated");
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = '2026-2'").get().finished_at);
  } finally {
    db.close();
  }
});


test("a bad index year leaves its progress untouched while the other year completes", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    documents: { "20040000": PDF.normal },
    failIndexYear: "2026",
    indexes: {
      2025: indexZip("2025", [row({ last: "Pelosi", first: "Nancy", date: "12/11/2025", docId: "20040000", year: "2025" })])
    }
  });
  try {
    const report = await runBackfill(db, {
      transport, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, log: () => {}
    });
    assert.equal(report.status, "partial");
    assert.ok(report.errors.some((error) => error.cik === "2026-index"));
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = '2025-2'").get().finished_at);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress WHERE cik LIKE '2026-%'").get().n, 0,
      "the failed year never claims a page");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1);
  } finally {
    db.close();
  }
});

test("a ticker's scattered trade dates are priced in chunks under the provider limit", async () => {
  const db = liveDb();
  const calls = [];
  const prices = {
    async getDailyBars(ticker, span = {}) {
      calls.push({ ticker, ...span });
      return { ok: true, bars: [], events: [] };
    }
  };
  const parsed = {
    ok: true,
    document: {
      rows: [
        { ticker: "SPY", trade_date: "2026-01-05" },
        { ticker: "SPY", trade_date: "2026-08-05" }
      ]
    }
  };
  try {
    const { price } = await import("../src/sources/house-ptr.js");
    const result = await price({ db, parsed, prices, at: AT });
    assert.ok(calls.length > 1, "a span over one chunk is split");
    for (const call of calls) {
      const width = (Date.parse(call.to) - Date.parse(call.from)) / 86_400_000 + 1;
      assert.ok(width <= 90, `chunk is ${width} days`);
    }
    assert.equal(result.unpriced.length, 2, "both missing bars stay explicit");
  } finally {
    db.close();
  }
});

test("a dry run walks both years, counts candidates and fetches no PDF", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    indexes: {
      2025: indexZip("2025", [row({ last: "Pelosi", first: "Nancy", date: "12/11/2025", docId: "20040000", year: "2025" })]),
      2026: indexZip("2026", [
        row({ last: "Pelosi", first: "Nancy", date: "12/01/2026", docId: "20036867", year: "2026" }),
        row({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/01/2026", docId: "20035807", year: "2026" })
      ])
    }
  });
  try {
    const report = await runBackfill(db, {
      transport, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, dryRun: true, rawDir: null, log: () => {}
    });
    assert.equal(report.status, "ok");
    assert.equal(report.would_fetch.length, 3);
    assert.deepEqual(transport.calls.documents, [], "no PDF request in a dry run");
    assert.equal(report.dry_run, true);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress").get().n, 0);
    assert.equal(db.prepare("SELECT dry_run FROM backfill_runs").get().dry_run, 1);
  } finally {
    db.close();
  }
});

test("a scan and an unresolved filer are barriers for their row, never for the page", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    documents: { "20035807": PDF.normal, "9116257": PDF.scan, "20034740": PDF.normal, "20036867": PDF.normal },
    indexes: {
      2025: indexZip("2025", [
        row({ last: "Pelosi", first: "Nancy", date: "12/11/2025", docId: "20040000", year: "2025" })
      ]),
      2026: indexZip("2026", [
        row({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/01/2026", docId: "20035807", year: "2026" }),
        row({ last: "Harshbarger", first: "Diana", stateDst: "TN01", date: "12/01/2026", docId: "9116257", year: "2026" }),
        row({ last: "Pappas", first: "Chris", stateDst: "NH01", date: "12/01/2026", docId: "20034740", year: "2026" }),
        row({ last: "Pelosi", first: "Nancy", date: "12/01/2026", docId: "20036867", year: "2026" })
      ])
    }
  });
  try {
    const report = await runBackfill(db, {
      transport, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, log: () => {}
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.equal(report.filings_fetched, 4, "all four PDFs are attempted");
    assert.equal(report.needs_ocr, 1);
    assert.equal(report.signals_stored, 3, "the two normal rows plus the unresolved store");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox WHERE state = 'needs_ocr'").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM identity_queue WHERE reason = 'unmatched'").get().n, 1);
    assert.equal(db.prepare("SELECT pages_done FROM backfill_progress WHERE cik = '2026-2'").get().pages_done, 1);
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress WHERE cik = '2026-2'").get().finished_at);
  } finally {
    db.close();
  }
});
