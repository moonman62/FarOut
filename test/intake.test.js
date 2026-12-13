// The intake seam. Nightly, backfill and retry all fetch one accession through `intakeAccession`,
// so fetch, raw naming and hash, store-or-deletion and run attribution exist once. Callers keep
// cursor, page and dry-run policy; every outcome here is typed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { intakeAccession, INTAKE_OUTCOMES } from "../src/intake.js";
import { advanceIngestCursor, inboxRow, startIngestRun } from "../src/repo.js";
import { runDaily } from "../src/run-daily.js";
import { runBackfill } from "../src/run-backfill.js";
import { form4Source } from "../src/sources/form4.js";

const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday, 17:00 in New York
const AT = OPEN.toISOString();
const iso = (days, base = OPEN) => new Date(base.getTime() - days * 86_400_000).toISOString();
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const CVCO = "0000278166";
const CVCO_ACCESSION = "0001628280-26-071170";
const CVCO_XML = readFileSync(new URL("./fixtures/form4/sale-cvco.xml", import.meta.url), "utf8");
const MALFORMED = readFileSync(new URL("./fixtures/form4/malformed.xml", import.meta.url), "utf8");

function withStatus(status, message = `HTTP ${status}`) {
  return Object.assign(new Error(message), { status });
}

/** One fake SEC transport shaped for both jobs: no network, recorded calls, optional missing url. */
function fakeTransport({ submissions = {}, documents = {}, urls = true } = {}) {
  const calls = [];
  return {
    calls,
    async submissions(cik) {
      calls.push({ kind: "submissions", cik });
      if (!(cik in submissions)) throw withStatus(404);
      return submissions[cik];
    },
    async submissionsPage(cik, name) {
      calls.push({ kind: "page", cik, name });
      throw withStatus(404);
    },
    async fetchAccession(cik, accession) {
      calls.push({ kind: "accession", cik, accession });
      const xml = documents[accession];
      if (xml === undefined) throw withStatus(404);
      if (xml === "gone") throw withStatus(403);
      return {
        xml,
        name: `${accession}.xml`,
        url: urls ? `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession}/form4.xml` : null
      };
    },
    async getDailyBars(ticker, span = {}) {
      calls.push({ kind: "prices", ticker, ...span });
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
  const add = (cik, ticker) => db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(cik, ticker, `${ticker} Inc`, AT, AT);
  add(CVCO, "CVCO");
  return db;
}

const context = (db, transport, over = {}) => ({
  db,
  transport,
  issuer: { cik: CVCO, ticker: "CVCO" },
  at: AT,
  rawDir: null,
  runId: null,
  ...over
});

const candidate = (over = {}) => ({ accession: CVCO_ACCESSION, form: "4", acceptedAt: iso(1), ...over });

test("the typed outcomes are the documented set", () => {
  assert.deepEqual([...INTAKE_OUTCOMES].sort(), ["deleted", "dry", "error", "needs_ocr", "parsed", "rejected", "skipped", "throttled"]);
});

test("a parsed intake writes the raw document with its hash and path, and stamps run attribution", async () => {
  const db = liveDb();
  const rawDir = mkdtempSync(join(tmpdir(), "farout-intake-"));
  const transport = fakeTransport({ documents: { [CVCO_ACCESSION]: CVCO_XML } });
  try {
    const runId = startIngestRun(db, { at: AT, trigger: "manual" });
    const result = await intakeAccession(context(db, transport, { rawDir, runId }), candidate());
    assert.equal(result.outcome, "parsed");
    assert.deepEqual(result.row_keys, [`${CVCO_ACCESSION}|non_derivative|0`]);

    const inbox = inboxRow(db, CVCO_ACCESSION);
    assert.equal(inbox.state, "parsed");
    assert.equal(inbox.raw_sha256, sha256(CVCO_XML));
    assert.match(inbox.raw_path, /0001628280-26-071170\.xml$/);
    assert.equal(readFileSync(inbox.raw_path, "utf8"), CVCO_XML);

    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.ingest_run_id, runId);
    assert.equal(signal.raw_path, inbox.raw_path);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("a missing transport URL falls back to the constructed archive URL", async () => {
  const db = liveDb();
  const transport = fakeTransport({ documents: { [CVCO_ACCESSION]: CVCO_XML }, urls: false });
  try {
    const result = await intakeAccession(context(db, transport), candidate());
    assert.equal(result.outcome, "parsed");
    assert.equal(
      inboxRow(db, CVCO_ACCESSION).document_url,
      `https://www.sec.gov/Archives/edgar/data/${Number(CVCO)}/000162828026071170/${CVCO_ACCESSION}.xml`
    );
  } finally {
    db.close();
  }
});

test("a malformed document is a typed rejection, not an error", async () => {
  const db = liveDb();
  const transport = fakeTransport({ documents: { [CVCO_ACCESSION]: MALFORMED } });
  try {
    const result = await intakeAccession(context(db, transport), candidate());
    assert.equal(result.outcome, "rejected");
    assert.ok(result.rejection?.message);
    assert.equal(inboxRow(db, CVCO_ACCESSION).state, "rejected");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  } finally {
    db.close();
  }
});

test("a 403 or 404 on fetch records a tolerated deletion and withdraws nothing else", async () => {
  const db = liveDb();
  const transport = fakeTransport({ documents: {} });
  try {
    const result = await intakeAccession(context(db, transport), candidate());
    assert.equal(result.outcome, "deleted");
    const inbox = inboxRow(db, CVCO_ACCESSION);
    assert.equal(inbox.state, "deleted");
    assert.ok(inbox.deleted_at);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  } finally {
    db.close();
  }
});

test("a known non-refetchable accession is skipped without a fetch; refetchKnown fetches it", async () => {
  const db = liveDb();
  const transport = fakeTransport({ documents: { [CVCO_ACCESSION]: CVCO_XML } });
  try {
    db.prepare(`INSERT INTO filings_inbox(accession, cik, ticker, form_type, filed_at, fetched_at, state)
      VALUES(?,?,?,?,?,?,'rejected')`).run(CVCO_ACCESSION, CVCO, "CVCO", "4", iso(1), AT);

    const skipped = await intakeAccession(context(db, transport), candidate());
    assert.equal(skipped.outcome, "skipped");
    assert.deepEqual(transport.calls, []);

    const refetched = await intakeAccession(context(db, transport, { refetchKnown: true }), candidate());
    assert.equal(refetched.outcome, "parsed");
    assert.deepEqual(transport.calls, [{ kind: "accession", cik: CVCO, accession: CVCO_ACCESSION }]);
  } finally {
    db.close();
  }
});

test("a dry run is typed and touches neither the transport nor the database", async () => {
  const db = liveDb();
  const transport = fakeTransport({ documents: { [CVCO_ACCESSION]: CVCO_XML } });
  try {
    const result = await intakeAccession(context(db, transport, { dryRun: true }), candidate());
    assert.equal(result.outcome, "dry");
    assert.deepEqual(transport.calls, []);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors").get().n, 0);
  } finally {
    db.close();
  }
});

test("a 429 is typed throttled and a 500 is typed error", async () => {
  const db = liveDb();
  try {
    const throttled = fakeTransport();
    throttled.fetchAccession = async () => { throw withStatus(429); };
    assert.equal((await intakeAccession(context(db, throttled), candidate())).outcome, "throttled");

    const broken = fakeTransport();
    broken.fetchAccession = async () => { throw withStatus(500); };
    assert.equal((await intakeAccession(context(db, broken), candidate())).outcome, "error");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------- job contract */

const ELTK = "0001178913";
const ELTK_ACCESSION = "0001178913-26-005301";
const ELTK_XML = readFileSync(new URL("./fixtures/form4/purchase-eltk.xml", import.meta.url), "utf8");

function addIssuer(db, cik, ticker) {
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(cik, ticker, `${ticker} Inc`, AT, AT);
}

function recent(rows) {
  return {
    name: "Fixture Corp",
    filings: {
      recent: {
        accessionNumber: rows.map((row) => row.accession),
        form: rows.map(() => "4"),
        acceptanceDateTime: rows.map((row) => row.accepted),
        filingDate: rows.map((row) => row.accepted.slice(0, 10)),
        primaryReportDate: rows.map((row) => row.accepted.slice(0, 10)),
        reportDate: rows.map((row) => row.accepted.slice(0, 10)),
        primaryDocument: rows.map(() => "form4.xml")
      },
      files: []
    }
  };
}

test("nightly runs through the seam: hash, URL fallback and run attribution", async () => {
  const db = liveDb();
  const transport = fakeTransport({
    submissions: { [CVCO]: recent([{ accession: CVCO_ACCESSION, accepted: iso(1) }]) },
    documents: { [CVCO_ACCESSION]: CVCO_XML },
    urls: false
  });
  try {
    const report = await runDaily(db, { transport, sources: [form4Source], now: OPEN, rawDir: null, trigger: "manual" });
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 1);

    const inbox = inboxRow(db, CVCO_ACCESSION);
    assert.equal(inbox.raw_sha256, sha256(CVCO_XML));
    assert.match(inbox.document_url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/278166\//);
    assert.equal(db.prepare("SELECT ingest_run_id FROM signals").get().ingest_run_id, report.run_id);
    assert.equal(db.prepare("SELECT last_accession FROM ingest_cursors WHERE cik = ?").get(CVCO).last_accession, CVCO_ACCESSION);
  } finally {
    db.close();
  }
});

test("backfill runs through the seam and gains the URL fallback and run attribution", async () => {
  const db = openDb(":memory:", { mode: "live" });
  addIssuer(db, ELTK, "ELTK");
  const transport = fakeTransport({
    submissions: { [ELTK]: recent([{ accession: ELTK_ACCESSION, accepted: iso(30) }]) },
    documents: { [ELTK_ACCESSION]: ELTK_XML },
    urls: false
  });
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: () => {} });
    assert.equal(report.status, "ok");
    assert.ok(report.signals_stored >= 1);

    const inbox = inboxRow(db, ELTK_ACCESSION);
    assert.equal(inbox.state, "parsed");
    assert.equal(inbox.raw_sha256, sha256(ELTK_XML));
    assert.equal(
      inbox.document_url,
      `https://www.sec.gov/Archives/edgar/data/${Number(ELTK)}/${ELTK_ACCESSION.replace(/-/g, "")}/${ELTK_ACCESSION}.xml`
    );
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.calibration, 1);
    assert.equal(signal.calibration_run, report.run_id);
    assert.equal(signal.ingest_run_id, report.run_id, "the backfill now stamps its run on the row");
  } finally {
    db.close();
  }
});

test("both jobs share one fake adapter and one store, and a rerun stays one row each", async () => {
  const db = liveDb();
  addIssuer(db, ELTK, "ELTK");
  const transport = fakeTransport({
    submissions: {
      [CVCO]: recent([{ accession: CVCO_ACCESSION, accepted: iso(1) }]),
      [ELTK]: recent([{ accession: ELTK_ACCESSION, accepted: iso(30) }])
    },
    documents: { [CVCO_ACCESSION]: CVCO_XML, [ELTK_ACCESSION]: ELTK_XML }
  });
  try {
    const night = await runDaily(db, { transport, sources: [form4Source], now: OPEN, rawDir: null, trigger: "manual" });
    assert.equal(night.status, "ok");
    const backfill = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: () => {} });
    assert.equal(backfill.status, "ok");

    const counts = () => [CVCO_ACCESSION, ELTK_ACCESSION]
      .map((accession) => db.prepare("SELECT COUNT(*) n FROM signals WHERE accession = ?").get(accession).n);
    const first = counts();
    assert.ok(first.every((n) => n >= 1));
    assert.ok(first[1] > 1, "the ELTK fixture carries several rows");

    await runBackfill(db, { sources: [form4Source], transport, now: OPEN, restart: true, rawDir: null, log: () => {} });
    assert.deepEqual(counts(), first, "a replay stores nothing twice");

    for (const accession of [CVCO_ACCESSION, ELTK_ACCESSION]) {
      assert.equal(inboxRow(db, accession).state, "parsed");
      assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox WHERE accession = ?").get(accession).n, 1);
    }
    assert.ok(transport.calls.some((call) => call.accession === CVCO_ACCESSION && call.cik === CVCO));
    assert.ok(transport.calls.some((call) => call.accession === ELTK_ACCESSION && call.cik === ELTK));
  } finally {
    db.close();
  }
});
