// The House store: rows become signals with the source contract copied on, an amendment supersedes
// its original through a source-scoped chain, and a rerun stores nothing twice. The intake seam is
// the public boundary under test — the store is never called directly in the job cases.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, crc32 } from "node:zlib";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import { intakeCandidate } from "../src/intake.js";
import { replaceMembers } from "../src/repo.js";
import { retryFiling } from "../src/retry.js";
import { runDaily } from "../src/run-daily.js";
import { getSource } from "../src/sources/index.js";

const SOURCE = "house-ptr";
const AT = "2026-12-10T22:00:00.000Z";
const OPEN = new Date(AT);
const YEAR = "2026";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");
const PDF = {
  normal: readFileSync(new URL("./fixtures/house/ptr-normal.pdf", import.meta.url)),
  derivatives: readFileSync(new URL("./fixtures/house/ptr-derivatives.pdf", import.meta.url)),
  amendment: readFileSync(new URL("./fixtures/house/ptr-amendment.pdf", import.meta.url)),
  amendmentOriginal: readFileSync(new URL("./fixtures/house/ptr-amendment-original.pdf", import.meta.url)),
  scan: readFileSync(new URL("./fixtures/house/ptr-scan.pdf", import.meta.url)),
  malformed: readFileSync(new URL("./fixtures/house/ptr-malformed.pdf", import.meta.url)),
  encrypted: readFileSync(new URL("./fixtures/house/ptr-encrypted.pdf", import.meta.url))
};

const source = () => getSource(SOURCE);

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  return db;
}

function withMembers(db) {
  replaceMembers(db, parseMemberData(MEMBER_DATA), { at: AT });
  return db;
}

const MEMBERS = {
  H001072: { bioguide_id: "H001072", name: "James French Hill", state: "AR", district: "02" },
  R000603: { bioguide_id: "R000603", name: "David Rouzer", state: "NC", district: "07" },
  H001086: { bioguide_id: "H001086", name: "Diana Harshbarger", state: "TN", district: "01" }
};

function candidate(docId, over = {}) {
  const member = over.member ?? MEMBERS[over.bioguide ?? "H001072"];
  return {
    source_id: SOURCE,
    external_id: docId,
    subject: `${YEAR}-${docId[0]}`,
    doc_id: docId,
    year: YEAR,
    form: "P",
    accepted_at: `${over.filingDate ?? "2026-12-10"}T00:00:00.000Z`,
    filing_date: over.filingDate ?? "2026-12-10",
    state_dst: over.state_dst ?? "AR02",
    member,
    ...over
  };
}

function transportFor(files) {
  const calls = [];
  return {
    calls,
    async fetchDocument(year, docId) {
      calls.push([year, docId]);
      const bytes = files[docId];
      if (!bytes) throw Object.assign(new Error(`HTTP 404 for ${docId}`), { status: 404 });
      return { bytes, name: `${docId}.pdf`, url: `https://example.test/${year}/${docId}.pdf` };
    }
  };
}

const OCR_OFF = async () => {
  const err = new Error("OCR needs tesseract and pdftoppm; missing tesseract.");
  err.code = "ocr_unavailable";
  throw err;
};

// The scanner is off by default here, so the store's own states are what is under test.
const ingest = (db, transport, item, over = {}) => intakeCandidate({
  db, source: source(), transport, at: AT, rawDir: null, ocr: OCR_OFF, ...over
}, item);

const signals = (db, sourceId = SOURCE) =>
  db.prepare("SELECT * FROM signals WHERE source_id = ? ORDER BY id").all(sourceId);

test("the House source keeps no SQL; repo owns every statement", () => {
  const source = readFileSync(new URL("../src/sources/house-ptr.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /db\.prepare\(/);
});

/* --------------------------------------------------------------- the store */

test("a parsed PTR stores signals with the contract, relationship, band and a derived fit", async () => {
  const db = withMembers(liveDb());
  try {
    const transport = transportFor({ "20035807": PDF.normal });
    const result = await ingest(db, transport, candidate("20035807"));
    assert.equal(result.outcome, "parsed", JSON.stringify(result.rejection));
    assert.deepEqual(result.row_keys, ["20035807|0"]);

    const [signal] = signals(db);
    assert.ok(signal, "a signal was stored");
    assert.equal(signal.external_id, "20035807|0");
    assert.equal(signal.accession, "20035807");
    assert.equal(signal.row_index, 0);
    assert.equal(signal.ticker, "JBGS");
    assert.equal(signal.source_id, SOURCE);
    assert.equal(signal.provenance_floor, 0.75);
    assert.equal(signal.relationship, "self");
    assert.equal(signal.amount_low, 1001);
    assert.equal(signal.amount_high, 15000);
    assert.equal(signal.committee_fit, 0, "no universe sector is known for this stub");
    assert.equal(signal.kind, "committee_adjacent_sell");
    assert.equal(signal.direction, "bearish");
    assert.equal(signal.informed_at, "2026-11-09");
    assert.equal(signal.observed_at, "2026-12-10T00:00:00.000Z");
    assert.equal(signal.actor_id, "bioguide:H001072");
    assert.equal(signal.asset, "JBG SMITH Properties Common Shares (JBGS) [ST]");
    assert.equal(signal.superseded_by, null);

    const inbox = db.prepare("SELECT * FROM filings_inbox").get();
    assert.equal(inbox.state, "parsed");
    assert.equal(inbox.source_id, SOURCE);
    assert.ok(inbox.raw_sha256, "the raw document hash is kept");
  } finally {
    db.close();
  }
});

test("a sparse derivative form stores every ticker row and keeps the exact amount", async () => {
  const db = liveDb();
  try {
    const transport = transportFor({ "20033725": PDF.derivatives });
    const result = await ingest(db, transport, candidate("20033725", {
      bioguide: "P000197", state_dst: "CA11", filingDate: "2026-01-23"
    }));
    assert.equal(result.outcome, "parsed");
    assert.ok(result.row_keys.length >= 15);

    const rows = signals(db);
    assert.ok(rows.every((row) => row.relationship === "spouse"));
    const spinoff = rows.find((row) => row.amount_low === 15);
    assert.equal(spinoff.amount_high, 15);
    assert.equal(spinoff.kind, "committee_adjacent_buy");
    assert.equal(spinoff.direction, "neutral");
    assert.ok(rows.some((row) => row.asset.includes("[OP]")));
  } finally {
    db.close();
  }
});

test("a scan stores needs_ocr and a malformed document stores a typed rejection", async () => {
  const db = liveDb();
  try {
    const scan = await ingest(db, transportFor({ "9116257": PDF.scan }), candidate("9116257", {
      bioguide: "H001086", state_dst: "TN01"
    }));
    assert.equal(scan.outcome, "needs_ocr");
    assert.deepEqual(scan.row_keys, []);
    const scanRow = db.prepare("SELECT * FROM filings_inbox WHERE accession = '9116257'").get();
    assert.equal(scanRow.state, "needs_ocr");
    assert.match(scanRow.reject_reason, /tesseract/);

    const bad = await ingest(db, transportFor({ "20035807": PDF.malformed }), candidate("20035807"));
    assert.equal(bad.outcome, "rejected");
    assert.match(bad.rejection.code, /malformed/);
    assert.equal(db.prepare("SELECT state FROM filings_inbox WHERE accession = '20035807'").get().state, "rejected");
  } finally {
    db.close();
  }
});

test("an encrypted PDF stores a typed rejection, never a crash", async () => {
  const db = liveDb();
  try {
    const result = await ingest(db, transportFor({ "20035807": PDF.encrypted }), candidate("20035807"));
    assert.equal(result.outcome, "rejected");
    assert.equal(result.rejection.code, "encrypted_pdf");
  } finally {
    db.close();
  }
});

test("a missing PDF is a typed tolerated deletion, never a crash", async () => {
  const db = liveDb();
  try {
    const result = await ingest(db, transportFor({}), candidate("29999999"));
    assert.equal(result.outcome, "deleted");
    assert.equal(result.status, 404);
    const inbox = db.prepare("SELECT * FROM filings_inbox WHERE accession = '29999999'").get();
    assert.equal(inbox.state, "deleted");
    assert.equal(inbox.source_id, SOURCE);
    assert.match(inbox.note, /404/);
  } finally {
    db.close();
  }
});

test("the raw PDF is retained with its content hash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-house-"));
  const db = liveDb();
  try {
    const result = await ingest(db, transportFor({ "20035807": PDF.normal }), candidate("20035807"), { rawDir: dir });
    assert.equal(result.outcome, "parsed");
    const inbox = db.prepare("SELECT * FROM filings_inbox WHERE accession = '20035807'").get();
    assert.ok(inbox.raw_path && existsSync(inbox.raw_path));
    assert.equal(inbox.raw_sha256, createHash("sha256").update(PDF.normal).digest("hex"));
    assert.deepEqual(readFileSync(inbox.raw_path), PDF.normal);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a rerun of the same document stores nothing twice", async () => {
  const db = liveDb();
  try {
    const transport = transportFor({ "20035807": PDF.normal });
    await ingest(db, transport, candidate("20035807"));
    const second = await ingest(db, transport, candidate("20035807"), { refetchKnown: true });
    assert.equal(second.outcome, "parsed");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 1);
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------------ amendments */

test("an amendment from FILINGS supersedes its original accession and never sums", async () => {
  const db = liveDb();
  try {
    const transport = transportFor({
      "20033758": PDF.amendmentOriginal,
      "20033759": PDF.amendment
    });
    const original = await ingest(db, transport, candidate("20033758", {
      bioguide: "R000603", state_dst: "NC07", filingDate: "2026-01-07"
    }));
    assert.equal(original.outcome, "parsed");

    const amended = await ingest(db, transport, candidate("20033759", {
      bioguide: "R000603", state_dst: "NC07", filingDate: "2026-01-07"
    }));
    assert.equal(amended.outcome, "parsed");

    const rows = signals(db);
    assert.equal(rows.length, 2, "both documents keep their stored rows");
    const oldRow = rows.find((row) => row.accession === "20033758");
    const newRow = rows.find((row) => row.accession === "20033759");
    assert.equal(oldRow.superseded_by, "20033759");
    assert.equal(newRow.superseded_by, null);

    const current = db.prepare(`
      SELECT COUNT(*) n, SUM(amount_high) high FROM signals
      WHERE source_id = ? AND superseded_by IS NULL`).get(SOURCE);
    assert.equal(current.n, 1, "only one row counts");
    assert.equal(current.high, newRow.amount_high, "the same band is not doubled");

    const oldInbox = db.prepare("SELECT * FROM filings_inbox WHERE accession = '20033758'").get();
    assert.equal(oldInbox.state, "superseded");
    assert.equal(oldInbox.superseded_by, "20033759");
    assert.equal(oldInbox.amendment_of, null);
    assert.equal(db.prepare("SELECT state FROM filings_inbox WHERE accession = '20033759'").get().state, "parsed");
  } finally {
    db.close();
  }
});

test("a second amendment keeps one head and an acyclic chain", async () => {
  const db = liveDb();
  try {
    const transport = transportFor({
      "20033758": PDF.amendmentOriginal,
      "20033759": PDF.amendment,
      "20033760": PDF.amendment
    });
    const base = { bioguide: "R000603", state_dst: "NC07", filingDate: "2026-01-07" };
    await ingest(db, transport, candidate("20033758", base));
    await ingest(db, transport, candidate("20033759", base));
    await ingest(db, transport, candidate("20033760", base));

    const active = signals(db).filter((row) => row.superseded_by === null);
    assert.equal(active.length, 1);
    assert.equal(active[0].accession, "20033760");
    const chain = new Map(signals(db).map((row) => [row.accession, row.superseded_by]));
    assert.equal(chain.get("20033758"), "20033759", "the older pointer moves along the chain");
    assert.equal(chain.get("20033759"), "20033760");
  } finally {
    db.close();
  }
});

test("supersession is scoped to the source: another source keeps the same accession", async () => {
  const db = liveDb();
  try {
    const transport = transportFor({ "20033758": PDF.amendmentOriginal, "20033759": PDF.amendment });
    const base = { bioguide: "R000603", state_dst: "NC07", filingDate: "2026-01-07" };
    await ingest(db, transport, candidate("20033758", base));

    // A foreign signal with the same accession and row external id, as a second source would store it.
    db.prepare(`INSERT INTO signals(external_id, ticker, lens, kind, direction, title, detail, strength,
      informed_at, observed_at, source_kind, source_ref, source_url, source_id, excerpt,
      provenance_quality, crowding, price_at_disclosure, accession, row_index)
      VALUES('20033758|0','BA','insiders','committee_adjacent_sell','bearish','t','d',1,
      '2025-12-09T00:00:00.000Z','2026-01-07T00:00:00.000Z','x','x','https://example.test/x','other-source',
      'x',0.5,0.1,0,'20033758',0)`).run();

    await ingest(db, transport, candidate("20033759", base));

    const foreign = db.prepare("SELECT * FROM signals WHERE source_id = 'other-source'").get();
    assert.equal(foreign.superseded_by, null, "a foreign accession is not superseded");
    assert.equal(signals(db, "other-source").length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox WHERE source_id = 'other-source'").get().n, 0);
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------------------ retry */

test("a retried rejection keeps its filing year and recovers the filer from the PDF", async () => {
  const db = withMembers(liveDb());
  try {
    const rejected = await ingest(db, transportFor({ "20035807": PDF.malformed }), candidate("20035807"));
    assert.equal(rejected.outcome, "rejected");
    assert.equal(db.prepare("SELECT state FROM filings_inbox WHERE accession = '20035807'").get().state, "rejected");

    const transport = transportFor({ "20035807": PDF.normal });
    const retried = await retryFiling(db, "20035807", { transport, at: AT, rawDir: null });
    assert.equal(retried.outcome, "parsed", JSON.stringify(retried.rejection));
    assert.deepEqual(transport.calls, [[YEAR, "20035807"]], "the year survives the retry");
    const [signal] = signals(db);
    assert.equal(signal.actor_id, "bioguide:H001072");
    assert.equal(db.prepare("SELECT state FROM filings_inbox WHERE accession = '20035807'").get().state, "parsed");
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------------------- jobs */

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

const indexRow = ({ last, first, stateDst, date, docId }) => `
  <Member><Prefix>Hon.</Prefix><Last>${last}</Last><First>${first}</First><Suffix />
  <FilingType>P</FilingType><StateDst>${stateDst}</StateDst><Year>${YEAR}</Year>
  <FilingDate>${date}</FilingDate><DocID>${docId}</DocID></Member>`;

test("a late trade stored by the nightly is priced through the run's price transport", async () => {
  const db = liveDb();
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES('0000278166','CVCO','CVCO Inc','Nasdaq','committed',?,?)`).run(AT, AT);
  const index = zipOf([[`${YEAR}FD.xml`, `<?xml version="1.0"?><FinancialDisclosure>
    ${indexRow({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/10/2026", docId: "20035807" })}
  </FinancialDisclosure>`]]);
  const transport = {
    async indexZip() { return index; },
    async memberData() { return MEMBER_DATA; },
    ...transportFor({ "20035807": PDF.normal })
  };
  const prices = {
    async getDailyBars(ticker) {
      if (ticker !== "JBGS") return { ok: true, bars: [], events: [] };
      return {
        ok: true,
        bars: [{ d: "2026-11-09", open: 26, high: 27, low: 25, close: 26.4, adjclose: 26.4, volume: 1000 }],
        events: []
      };
    }
  };
  try {
    const report = await runDaily(db, {
      transport: {}, transports: { [SOURCE]: transport }, prices, sources: [source()],
      now: OPEN, rawDir: null, trigger: "manual"
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    const [signal] = signals(db);
    assert.equal(signal.price_usd, 26.4, "the trade-date close reached the store");
    assert.equal(signal.price_at_disclosure, 26.4);
    assert.equal(signal.price_fallback, 1);
    assert.deepEqual(signal.source_id, SOURCE);
  } finally {
    db.close();
  }
});

test("run counts flow through the shared classifier: parsed, needs_ocr and rejected", async () => {
  const db = liveDb();
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES('0000278166','CVCO','CVCO Inc','Nasdaq','committed',?,?)`).run(AT, AT);
  const index = zipOf([[`${YEAR}FD.xml`, `<?xml version="1.0"?><FinancialDisclosure>
    ${indexRow({ last: "Hill", first: "James French", stateDst: "AR02", date: "12/10/2026", docId: "20035807" })}
    ${indexRow({ last: "Harshbarger", first: "Diana", stateDst: "TN01", date: "12/10/2026", docId: "9116257" })}
    ${indexRow({ last: "Rouzer", first: "David", stateDst: "NC07", date: "12/10/2026", docId: "20033759" })}
  </FinancialDisclosure>`]]);
  const transport = {
    async indexZip() { return index; },
    async memberData() { return MEMBER_DATA; },
    ...transportFor({
      "20035807": PDF.normal,
      "9116257": PDF.scan,
      "20033759": PDF.malformed
    })
  };
  try {
    const report = await runDaily(db, {
      transport: {}, transports: { [SOURCE]: transport }, sources: [source()],
      now: OPEN, rawDir: null, trigger: "manual"
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.equal(report.filings_fetched, 3);
    assert.equal(report.signals_stored, 1);
    assert.equal(report.needs_ocr, 1);
    assert.equal(report.rejects, 1);
  } finally {
    db.close();
  }
});


