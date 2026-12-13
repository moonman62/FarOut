// The daily company index is a safety net after submissions: a miss in submissions is recovered,
// the universe bounds it, accessions dedupe and the JSON index is the fallback.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { form4Source } from "../src/sources/form4.js";

const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday, 17:00 in New York
const CVCO = "0000278166";
const XML = readFileSync(new URL("./fixtures/form4/sale-cvco.xml", import.meta.url), "utf8");

function feed(accessions = []) {
  return {
    name: "CAVCO INDUSTRIES, INC.",
    filings: {
      recent: {
        accessionNumber: accessions,
        form: accessions.map(() => "4"),
        acceptanceDateTime: accessions.map(() => "2026-12-10T21:00:00.000Z"),
        filingDate: accessions.map(() => "2026-12-10"),
        primaryDocument: accessions.map(() => "form4.xml")
      }
    }
  };
}

/** One fixed-width company.idx line, exactly as the real index lays it out. */
function indexLine(accession, { form = "4", cik = CVCO, filed = "2026-12-10" } = {}) {
  return `${"CAVCO INDUSTRIES, INC.".padEnd(62).slice(0, 62)}${form.padEnd(12).slice(0, 12)}`
    + `${cik.padEnd(12)}${filed.padEnd(12)}edgar/data/${Number(cik)}/${accession}.txt`;
}

const INDEX = ["Company Name".padEnd(62) + "Form Type   CIK         Date Filed  File Name", "-".repeat(100)].join("\n");

function fakeSec({ submissions = {}, documents = {}, index = null, json = null } = {}) {
  const calls = [];
  return {
    calls,
    async submissions(cik) {
      calls.push({ kind: "submissions", cik });
      return submissions[cik] ?? feed([]);
    },
    async fetchAccession(cik, accession) {
      calls.push({ kind: "accession", cik, accession });
      if (!(accession in documents)) throw Object.assign(new Error("HTTP 404"), { status: 404 });
      return { xml: documents[accession], name: `${accession}.xml`, url: "https://www.sec.gov/x.xml" };
    },
    async companyIndex(day) {
      calls.push({ kind: "companyIndex", day });
      return index;
    },
    async dailyIndexJson(day) {
      calls.push({ kind: "dailyIndexJson", day });
      return json;
    }
  };
}

function liveDb({ universe = [[CVCO, "CVCO"]] } = {}) {
  const db = openDb(":memory:", { mode: "live" });
  const at = OPEN.toISOString();
  for (const [cik, ticker] of universe) {
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(cik, ticker, `${ticker} Inc`, at, at);
  }
  return db;
}

const options = (transport, over = {}) => ({ transport, sources: [form4Source], now: OPEN, rawDir: null, ...over });

test("a submissions miss is recovered from the company index after submissions", async () => {
  const db = liveDb();
  const accession = "0000278166-26-000099";
  const transport = fakeSec({
    index: [INDEX, indexLine(accession, { cik: "278166" })].join("\n"),
    documents: { [accession]: XML }
  });
  try {
    const report = await runDaily(db, options(transport));
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.equal(report.signals_stored, 1);
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "parsed");
    assert.deepEqual(transport.calls.map((call) => call.kind), ["submissions", "companyIndex", "accession"]);
    assert.equal(db.prepare("SELECT observed_at FROM signals").get().observed_at, "2026-12-10T23:59:59.000Z");
  } finally {
    db.close();
  }
});

test("the index is filtered to the universe and accessions already offered are not fetched twice", async () => {
  const db = liveDb({ universe: [[CVCO, "CVCO"], ["0000000002", "OTHER"]] });
  const seen = "0000278166-26-000001";
  const indexed = "0000278166-26-000002";
  const other = "0000000002-26-000003";
  const outside = "0000000009-26-000004";
  const transport = fakeSec({
    submissions: { [CVCO]: feed([seen]) },
    index: [INDEX, indexLine(seen), indexLine(indexed), indexLine(other, { cik: "0000000002" }), indexLine(outside, { cik: "0000000009" })].join("\n"),
    documents: { [seen]: XML, [indexed]: XML, [other]: XML, [outside]: XML }
  });
  try {
    const report = await runDaily(db, options(transport));
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    const fetched = transport.calls.filter((call) => call.kind === "accession").map((call) => call.accession);
    assert.deepEqual(fetched.sort(), [seen, indexed, other].sort(), "the submissions copy is not fetched twice and outside CIKs are skipped");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 3);
  } finally {
    db.close();
  }
});

test("the JSON index is the fallback when the text index is absent", async () => {
  const db = liveDb();
  const accession = "0000278166-26-000098";
  const transport = fakeSec({
    index: null,
    json: [{ cik: CVCO, formType: "4", dateFiled: "2026-12-10", fileName: `edgar/data/278166/${accession}.txt` }],
    documents: { [accession]: XML }
  });
  try {
    const report = await runDaily(db, options(transport));
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.equal(report.signals_stored, 1);
    assert.ok(transport.calls.some((call) => call.kind === "dailyIndexJson"));
  } finally {
    db.close();
  }
});

test("a dry run lists an index candidate without writing", async () => {
  const db = liveDb();
  const accession = "0000278166-26-000097";
  const transport = fakeSec({ index: [INDEX, indexLine(accession)].join("\n"), documents: { [accession]: XML } });
  try {
    const report = await runDaily(db, options(transport, { dryRun: true }));
    assert.equal(report.fetch_planned, 1);
    assert.equal(report.would_fetch[0].accession, accession);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  } finally {
    db.close();
  }
});

