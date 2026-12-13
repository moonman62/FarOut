// Twelve-month calibration backfill: page walking, calibration marks, resume, historical pricing,
// out-of-order re-derivation and the role evidence it leaves behind. Fakes only, no network.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openDb } from "../src/db.js";
import { selectBackfillFilings, backfillWindow, backfillPages, normaliseFilings } from "../src/backfill.js";
import { storeFiling } from "../src/filings.js";
import { runBackfill } from "../src/run-backfill.js";
import { form4Source } from "../src/sources/form4.js";
import { calibrationReport, computeCalibration } from "../src/calibration.js";

const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday; no calendar gate on a backfill
const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => { void keyPath; });
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

const iso = (days, base = OPEN) => new Date(base.getTime() - days * 86_400_000).toISOString();

/** One submissions body in the documented columnar shape. */
function recentBody(rows) {
  return {
    name: "Fixture Corp",
    filings: {
      recent: {
        accessionNumber: rows.map((r) => r.accession),
        form: rows.map((r) => r.form ?? "4"),
        acceptanceDateTime: rows.map((r) => r.accepted ?? iso(1)),
        filingDate: rows.map((r) => (r.accepted ?? iso(1)).slice(0, 10)),
        reportDate: rows.map((r) => (r.report ?? (r.accepted ?? iso(1)).slice(0, 10))),
        primaryDocument: rows.map(() => "form4.xml")
      },
      files: []
    }
  };
}

/* --------------------------------------------------------- window */

test("the backfill window is the twelve months before now", () => {
  const window = backfillWindow(OPEN);
  assert.equal(window.to, OPEN.toISOString());
  assert.equal(window.from, "2025-12-10T22:00:00.000Z");
  const eleven = backfillWindow(OPEN, { months: 1 });
  assert.equal(eleven.from, "2026-11-10T22:00:00.000Z");
});

/* -------------------------------------------------- page selection */

test("pages are walked newest first and stop at the window floor", () => {
  const body = {
    filings: {
      recent: recentBody([{ accession: "A" }]).filings.recent,
      files: [
        { name: "p-old", filingFrom: "2024-01-01", filingTo: "2024-03-01", filingCount: 2 },
        { name: "p-new", filingFrom: "2025-11-01", filingTo: "2025-12-31", filingCount: 3 },
        { name: "p-mid", filingFrom: "2025-06-01", filingTo: "2025-07-31", filingCount: 4 }
      ]
    }
  };
  const pages = backfillPages(body, backfillWindow(OPEN));
  // p-new overlaps the window floor; p-mid and p-old end before it.
  assert.deepEqual(pages.map((p) => p.name ?? "recent"), ["recent", "p-new"]);
  assert.deepEqual(pages[0], { kind: "recent" });
});

test("only 4 and 4/A inside the window are selected, once each", () => {
  const window = backfillWindow(OPEN);
  const body = recentBody([
    { accession: "keep-1", accepted: iso(30) },
    { accession: "keep-2", form: "4/A", accepted: iso(40) },
    { accession: "keep-1", accepted: iso(30) },
    { accession: "too-old-2", accepted: "2025-12-10T21:00:00.000Z" },
    { accession: "at-floor", accepted: "2025-12-10T22:00:00.000Z" },
    { accession: "not-form4", form: "10-K", accepted: iso(30) },
    { accession: "", accepted: iso(30) },
    { accession: "undated", accepted: "" }
  ]);
  const { selected, skipped } = selectBackfillFilings(body, { window });
  assert.deepEqual(selected.map((r) => r.accession), ["keep-1", "keep-2", "at-floor"]);
  assert.equal(selected[0].acceptedAt, iso(30));
  assert.equal(skipped.form, 1);
  assert.equal(skipped.duplicate, 1);
  assert.equal(skipped.old, 1);
  assert.equal(skipped.undated, 2);
});

test("a page body in the object-array shape normalises like the columnar recent shape", () => {
  const rows = normaliseFilings({ filings: [{ accessionNumber: "P-1", form: "4", acceptanceDateTime: iso(2) }] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].accession, "P-1");
  assert.equal(rows[0].acceptedAt, iso(2));
});

/* ------------------------------------------------- calibration plumbing */

const PURCHASE = readFileSync(new URL("./fixtures/form4/purchase-eltk.xml", import.meta.url), "utf8");
const PRE_2023 = readFileSync(new URL("./fixtures/form4/pre-2023-no-flags.xml", import.meta.url), "utf8");

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

test("both modes gain the calibration flag and the backfill tables", () => {
  for (const mode of ["demo", "live"]) {
    const db = openDb(":memory:", { mode });
    try {
      const columns = db.prepare("PRAGMA table_info(signals)").all().map((r) => r.name);
      assert.ok(columns.includes("calibration"));
      assert.ok(columns.includes("calibration_run"));
      for (const table of ["backfill_runs", "backfill_progress", "calibration_evidence", "price_history_ranges"]) {
        assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), `${mode}: ${table}`);
      }
    } finally {
      db.close();
    }
  }
});

test("a store can mark its rows as calibration evidence without changing the parse", () => {
  const db = liveDb();
  try {
    const outcome = storeFiling(db, {
      accession: "0001178913-26-005301", cik: "0001178913", ticker: "ELTK", formType: "4",
      filedAt: iso(200), fetchedAt: OPEN.toISOString(), rawXml: PURCHASE, calibration: 1, calibrationRun: 7
    });
    assert.equal(outcome.state, "parsed");
    const rows = db.prepare("SELECT calibration, calibration_run, informed_at, observed_at FROM signals WHERE accession = ?").all("0001178913-26-005301");
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.equal(row.calibration, 1);
      assert.equal(row.calibration_run, 7);
      assert.equal(row.observed_at, iso(200), "observed time is the acceptance timestamp");
      assert.notEqual(row.informed_at, row.observed_at, "informed time is the transaction date");
    }
  } finally {
    db.close();
  }
});

test("a pre-2023 filing with no 10b5-1 flag stores as a purchase, not a rejection", () => {
  const db = liveDb();
  try {
    const outcome = storeFiling(db, {
      accession: "0000320193-22-000001", cik: "0000320193", ticker: "AAPL", formType: "4",
      filedAt: "2022-03-16T20:00:00.000Z", fetchedAt: OPEN.toISOString(), rawXml: PRE_2023, calibration: 1, calibrationRun: 1
    });
    assert.equal(outcome.state, "parsed");
    const row = db.prepare("SELECT kind, plan_flag, direction FROM signals").get();
    assert.equal(row.kind, "open_market_buy");
    assert.equal(row.plan_flag, 0);
    assert.equal(row.direction, "bullish");
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "parsed");
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------------- job */

const DAY_MS_LOCAL = 86_400_000;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS_LOCAL).toISOString().slice(0, 10);

function form4Xml({
  ticker = "AAA", cik = "0000000001", ownerCik = "0000009001", name = "Ada Buyer",
  role = "ceo", code = "P", shares = 1000, price = 100, date = iso(30).slice(0, 10)
} = {}) {
  const flags = role === "ceo" ? "<isOfficer>1</isOfficer><officerTitle>Chief Executive Officer</officerTitle>"
    : role === "cfo" ? "<isOfficer>1</isOfficer><officerTitle>Chief Financial Officer</officerTitle>"
    : role === "ten_percent_owner" ? "<isTenPercentOwner>1</isTenPercentOwner>"
    : "<isDirector>1</isDirector>";
  const priceXml = price == null ? "" : `<transactionPricePerShare><value>${price}</value></transactionPricePerShare>`;
  return `<ownershipDocument><documentType>4</documentType><periodOfReport>${date}</periodOfReport>
    <issuer><issuerCik>${cik}</issuerCik><issuerName>${ticker} Inc</issuerName><issuerTradingSymbol>${ticker}</issuerTradingSymbol></issuer>
    <reportingOwner><reportingOwnerId><rptOwnerCik>${ownerCik}</rptOwnerCik><rptOwnerName>${name}</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship>${flags}</reportingOwnerRelationship></reportingOwner>
    <nonDerivativeTable><nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
    <transactionDate><value>${date}</value></transactionDate>
    <transactionCoding><transactionCode>${code}</transactionCode></transactionCoding>
    <transactionAmounts><transactionShares><value>${shares}</value></transactionShares>${priceXml}
    <transactionAcquiredDisposedCode><value>${code === "S" ? "D" : "A"}</value></transactionAcquiredDisposedCode></transactionAmounts>
    <postTransactionAmounts><sharesOwnedFollowingTransaction><value>10000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
    <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature>
    </nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>`;
}

function withStatus(status, message = `HTTP ${status}`) {
  return Object.assign(new Error(message), { status });
}

function fixtureTransport({ submissions = {}, pages = {}, documents = {}, closeFor = () => 100, priceFails = false } = {}) {
  const calls = [];
  const transport = {
    calls,
    async submissions(cik) {
      calls.push({ kind: "submissions", cik });
      if (!(cik in submissions)) throw withStatus(404);
      return submissions[cik];
    },
    async submissionsPage(cik, name) {
      calls.push({ kind: "page", cik, name });
      if (!(name in pages)) throw withStatus(404);
      return pages[name];
    },
    async fetchAccession(cik, accession) {
      calls.push({ kind: "accession", cik, accession });
      const document = documents[accession];
      if (document === undefined) throw withStatus(404);
      if (document === "gone") throw withStatus(403);
      return { xml: document, name: `${accession}.xml`, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession}/x.xml` };
    },
    async getDailyBars(ticker, span = {}) {
      calls.push({ kind: "prices", ticker, ...span });
      if (priceFails) return { ok: false, reason: "fetch_failed" };
      const bars = [];
      let value = closeFor(ticker);
      for (let d = span.from; d <= span.to; d = addDays(d, 1)) {
        const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
        if (weekday === 0 || weekday === 6) continue;
        bars.push({ d, close: value });
        value = Number((value * 1.001).toFixed(4));
      }
      return { ok: true, bars, events: [] };
    }
  };
  return transport;
}

const noLog = () => {};

function addUniverse(db, cik, ticker, { delisted = false } = {}) {
  const at = OPEN.toISOString();
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at, delisted_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?,?)`).run(cik, ticker, `${ticker} Inc`, at, at, delisted ? at : null);
}

function seedCohort(db) {
  const at = OPEN.toISOString();
  db.prepare(`INSERT INTO paper_books(d, side, rules_version, notional, created_at) VALUES('2026-12-01','long','ledger-1',100000,?)`).run(at);
  db.prepare(`INSERT INTO cohorts(row_key, ticker, direction, kind, observed_at, horizon_days, created_at)
    VALUES('sentinel|non_derivative|0','OLD','bullish','open_market_buy',?,5,?)`).run(at, at);
}

/* dry run */

test("a backfill dry run counts the filings it would fetch and writes no signal or progress", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const transport = fixtureTransport({
    submissions: { "0000000001": recentBody([{ accession: "A-1", accepted: iso(20) }]) },
    documents: { "A-1": form4Xml() }
  });
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, dryRun: true, rawDir: null, log: noLog });
    assert.equal(report.dry_run, true);
    assert.equal(report.would_fetch.length, 1);
    assert.deepEqual(report.would_fetch[0], {
      cik: "0000000001", ticker: "AAA", accession: "A-1", form: "4", accepted_at: iso(20)
    });
    assert.deepEqual(transport.calls.filter((c) => c.kind === "accession"), []);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM backfill_progress").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors").get().n, 0);
    assert.equal(db.prepare("SELECT dry_run FROM backfill_runs").get().dry_run, 1);
  } finally {
    db.close();
  }
});

/* real run */

test("a backfill stores calibration-marked live rows, prices the history and leaves the ledger alone", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  seedCohort(db);
  db.prepare("INSERT INTO ingest_cursors(cik, last_accession, last_acceptance_at, updated_at) VALUES('0000000001','OLD',?,?)")
    .run(iso(400), OPEN.toISOString());
  const at = iso(30);
  const transport = fixtureTransport({
    submissions: { "0000000001": recentBody([
      { accession: "A-1", accepted: at, report: at.slice(0, 10) },
      { accession: "A-2", accepted: iso(25), report: iso(25).slice(0, 10) }
    ]) },
    documents: {
      "A-1": form4Xml({ date: iso(31).slice(0, 10), price: null, shares: 500 }),
      "A-2": form4Xml({ date: iso(26).slice(0, 10), code: "S", shares: 200, price: 50 })
    }
  });
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 2);
    assert.equal(report.deletions, 0);

    const rows = db.prepare("SELECT * FROM signals ORDER BY id").all();
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.source, "live");
      assert.equal(row.calibration, 1);
      assert.equal(row.calibration_run, report.run_id);
      assert.notEqual(row.informed_at, row.observed_at);
      assert.equal(row.observed_at, db.prepare("SELECT filed_at FROM filings_inbox WHERE accession = ?").get(row.accession).filed_at);
    }
    const fellBack = rows.find((r) => r.accession === "A-1");
    assert.equal(fellBack.price_fallback, 1);
    assert.ok(fellBack.price_usd > 0, "the historical close fills the missing price");

    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 1, "only the sentinel cohort exists");
    assert.equal(db.prepare("SELECT ticker FROM cohorts").get().ticker, "OLD");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_books").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_positions").get().n, 0);
    const cursor = db.prepare("SELECT last_accession, last_acceptance_at FROM ingest_cursors").get();
    assert.equal(cursor.last_accession, "OLD", "the nightly cursor keeps its seven-day window");
    assert.equal(cursor.last_acceptance_at, iso(400));
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress").get().finished_at);
    assert.equal(db.prepare("SELECT finished_at FROM backfill_runs").get().finished_at, OPEN.toISOString());
    assert.equal(db.prepare("SELECT finished_at FROM backfill_progress").get().finished_at, OPEN.toISOString());
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'calibration_computed_at'").get().value, OPEN.toISOString());
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'methodology_version'").get().value, "aix-3");
    assert.equal(db.prepare("SELECT status FROM backfill_runs").get().status, "ok");
  } finally {
    db.close();
  }
});

/* resume */

test("an interrupted backfill resumes at the unfinished page without refetching the completed one", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const pageName = "CIK0000000001-filings-2025.json";
  const recent = recentBody([{ accession: "A-1", accepted: iso(20) }]);
  recent.filings.files = [{ name: pageName, filingFrom: "2025-01-01", filingTo: "2025-12-31" }];
  const page = recentBody([{ accession: "A-2", accepted: iso(300) }, { accession: "A-3", accepted: iso(310) }]);
  const documents = {
    "A-1": form4Xml({ date: iso(21).slice(0, 10) }),
    "A-2": form4Xml({ date: iso(301).slice(0, 10) }),
    "A-3": form4Xml({ date: iso(311).slice(0, 10) })
  };
  const transport = fixtureTransport({ submissions: { "0000000001": recent }, pages: { [pageName]: page }, documents });
  const failOnce = new Set(["A-2"]);
  const fetchAccession = transport.fetchAccession;
  transport.fetchAccession = async (cik, accession) => {
    if (failOnce.delete(accession)) throw withStatus(500);
    return fetchAccession(cik, accession);
  };
  try {
    const first = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(first.status, "partial");
    assert.equal(first.signals_stored, 1);
    assert.equal(db.prepare("SELECT pages_done, finished_at FROM backfill_progress").get().pages_done, 1);
    assert.equal(db.prepare("SELECT finished_at FROM backfill_progress").get().finished_at, null);

    transport.calls.length = 0;
    const second = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(second.status, "ok");
    assert.equal(second.signals_stored, 2);
    assert.deepEqual(
      transport.calls.filter((c) => c.kind === "accession").map((c) => c.accession),
      ["A-2", "A-3"],
      "the completed recent page is not fetched again"
    );
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 3);
    assert.ok(db.prepare("SELECT finished_at FROM backfill_progress").get().finished_at);
  } finally {
    db.close();
  }
});

/* 403/404 on re-fetch */

test("a 403 on a re-offered accession is recorded as a deletion and the page continues", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const body = recentBody([{ accession: "A-1", accepted: iso(20) }, { accession: "A-2", accepted: iso(21) }]);
  const documents = { "A-1": form4Xml({ date: iso(21).slice(0, 10) }), "A-2": form4Xml({ date: iso(22).slice(0, 10) }) };
  const transport = fixtureTransport({ submissions: { "0000000001": body }, documents });
  try {
    await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 2);

    // The page is offered again, as a resume would, and EDGAR now answers 403.
    db.prepare("UPDATE backfill_progress SET pages_done = 0, finished_at = NULL").run();
    documents["A-1"] = "gone";
    transport.calls.length = 0;
    const second = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(second.status, "ok");
    assert.equal(second.deletions, 1);
    const withdrawn = db.prepare("SELECT withdrawn_at FROM signals WHERE accession = 'A-1'").get();
    assert.ok(withdrawn.withdrawn_at);
    assert.equal(db.prepare("SELECT state, deleted_at FROM filings_inbox WHERE accession = 'A-1'").get().state, "deleted");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals WHERE accession = 'A-2'").get().n, 1);
  } finally {
    db.close();
  }
});

/* delisted names */

test("a delisted universe name is backfilled too, so the sample is not survivor-only", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  addUniverse(db, "0000000002", "GONE", { delisted: true });
  const transport = fixtureTransport({
    submissions: {
      "0000000001": recentBody([{ accession: "A-1", accepted: iso(20) }]),
      "0000000002": recentBody([{ accession: "G-1", accepted: iso(20) }])
    },
    documents: { "A-1": form4Xml({ date: iso(21).slice(0, 10) }), "G-1": form4Xml({ ticker: "GONE", cik: "0000000002", date: iso(21).slice(0, 10) }) }
  });
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(report.status, "ok");
    assert.deepEqual(transport.calls.filter((c) => c.kind === "submissions").map((c) => c.cik).sort(), ["0000000001", "0000000002"]);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 2);
    assert.equal(db.prepare("SELECT cik FROM backfill_progress ORDER BY cik").all().map((r) => r.cik).join(","), "0000000001,0000000002");
  } finally {
    db.close();
  }
});

/* out-of-order re-derivation */

test("newest-first history still derives the cluster on every out-of-order row", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const rows = [
    { accession: "A-3", accepted: iso(21), report: iso(22).slice(0, 10) },
    { accession: "A-2", accepted: iso(22), report: iso(23).slice(0, 10) },
    { accession: "A-1", accepted: iso(23), report: iso(24).slice(0, 10) }
  ];
  const documents = {
    "A-3": form4Xml({ date: iso(22).slice(0, 10) }),
    "A-2": form4Xml({ date: iso(23).slice(0, 10) }),
    "A-1": form4Xml({ date: iso(24).slice(0, 10) })
  };
  const transport = fixtureTransport({ submissions: { "0000000001": recentBody(rows) }, documents });
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(report.status, "ok");
    const stored = db.prepare("SELECT kind, strength FROM signals").all();
    assert.equal(stored.length, 3);
    for (const row of stored) {
      assert.equal(row.kind, "cluster_buy");
      assert.ok(row.strength >= 4, `strength ${row.strength}`);
    }
  } finally {
    db.close();
  }
});

/* calibration */

test("calibration measures role evidence, excludes open horizons and recomputes idempotently", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const rise = (ticker) => (ticker === "AAA" ? 100 : 100);
  const transport = fixtureTransport({
    submissions: { "0000000001": recentBody([
      { accession: "C-1", accepted: iso(59), report: iso(60).slice(0, 10) },
      { accession: "C-2", accepted: iso(69), report: iso(70).slice(0, 10) },
      { accession: "C-3", accepted: iso(2) }
    ]) },
    documents: {
      "C-1": form4Xml({ role: "ceo", date: iso(60).slice(0, 10), shares: 1000, price: 100 }),
      "C-2": form4Xml({ role: "director", code: "S", date: iso(70).slice(0, 10), shares: 1000, price: 100 }),
      "C-3": form4Xml({ role: "ceo", date: iso(3).slice(0, 10), shares: 1000, price: 100 })
    },
    closeFor: rise
  });
  const notesPath = join(mkdtempSync(join(tmpdir(), "farout-notes-")), "notes.md");
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, notesPath, log: noLog });
    assert.equal(report.status, "ok");
    assert.equal(report.evaluated, 2, "the two closed horizons are evaluated");
    assert.equal(report.pending, 1, "the recent purchase has no exit yet");

    const evidence = db.prepare("SELECT * FROM calibration_evidence").all();
    const ceo = evidence.find((r) => r.role === "ceo");
    const director = evidence.find((r) => r.role === "director");
    assert.equal(ceo.n, 1);
    assert.equal(ceo.hits, 1, "the purchase rose over the horizon");
    assert.equal(director.n, 1);
    assert.equal(director.hits, 0, "the sale rose against its direction");

    const before = db.prepare("SELECT role, n, hits FROM calibration_evidence ORDER BY role").all();
    computeCalibration(db, { at: OPEN.toISOString(), window: backfillWindow(OPEN), horizonDays: 20 });
    const after = db.prepare("SELECT role, n, hits FROM calibration_evidence ORDER BY role").all();
    assert.deepEqual(after.map((r) => ({ ...r })), before.map((r) => ({ ...r })), "recompute replaces, never adds");

    const notes = readFileSync(notesPath, "utf8");
    assert.match(notes, /Survivorship/);
    assert.match(notes, /Amendment bias/);
    assert.match(notes, /Evaluated: 2/);
  } finally {
    db.close();
    rmSync(dirname(notesPath), { recursive: true, force: true });
  }
});

test("the calibration report pairs empirical evidence with the role prior", () => {
  const db = liveDb();
  const at = OPEN.toISOString();
  db.prepare("INSERT INTO calibration_evidence(role, horizon_days, n, hits, updated_at) VALUES('ceo',20,10,7,?)").run(at);
  db.prepare("INSERT INTO calibration_evidence(role, horizon_days, n, hits, updated_at) VALUES('director',20,2,0,?)").run(at);
  const report = calibrationReport(db, { at });
  const ceo = report.items.find((i) => i.role === "ceo");
  assert.equal(ceo.prior, 0.65);
  assert.equal(ceo.empirical, 0.7);
  assert.equal(ceo.usable, true);
  assert.ok(Math.abs(ceo.posterior - (10 * 0.7 + 20 * 0.65) / 30) < 1e-6);
  const director = report.items.find((i) => i.role === "director");
  assert.equal(director.usable, false, "two cohorts are below the floor");
  assert.ok(report.operator_notes.some((n) => /survivorship/i.test(n)));
  assert.ok(report.operator_notes.some((n) => /amendment/i.test(n)));
  db.close();
});

/* guards */

test("the backfill refuses a demo database and an empty universe", async () => {
  const demo = openDb(":memory:");
  try {
    const report = await runBackfill(demo, { transport: fixtureTransport(), now: OPEN, rawDir: null, log: noLog });
    assert.equal(report.status, "skipped");
    assert.match(report.skipped_reason, /live-desk job/);
  } finally {
    demo.close();
  }

  const db = liveDb();
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport: fixtureTransport(), now: OPEN, rawDir: null, log: noLog });
    assert.equal(report.status, "skipped");
    assert.match(report.skipped_reason, /universe is empty/);
  } finally {
    db.close();
  }
});

test("a completed issuer is skipped on a rerun and refetched only with restart", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const transport = fixtureTransport({
    submissions: { "0000000001": recentBody([{ accession: "A-1", accepted: iso(20) }]) },
    documents: { "A-1": form4Xml({ date: iso(21).slice(0, 10) }) }
  });
  try {
    await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    transport.calls.length = 0;

    const rerun = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(rerun.status, "ok");
    assert.deepEqual(transport.calls, [], "a completed issuer costs no request");

    const restarted = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, restart: true, log: noLog });
    assert.equal(restarted.status, "ok");
    assert.equal(restarted.filings_fetched, 1, "restart replays the issuer");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1, "and does not duplicate");
  } finally {
    db.close();
  }
});

test("a fresh running backfill blocks a second one, a stale one does not", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const at = OPEN.toISOString();
  db.prepare("INSERT INTO backfill_runs(started_at, status, window_from, window_to) VALUES(?, 'running', ?, ?)")
    .run(new Date(OPEN.getTime() - 5 * 60_000).toISOString(), "2025-12-10T00:00:00.000Z", at);
  const transport = fixtureTransport({ submissions: { "0000000001": recentBody([{ accession: "A-1", accepted: iso(20) }]) }, documents: { "A-1": form4Xml() } });
  try {
    const blocked = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(blocked.status, "skipped");
    assert.match(blocked.skipped_reason, /already running/);

    db.prepare("UPDATE backfill_runs SET started_at = ?").run(new Date(OPEN.getTime() - 4 * 3_600_000).toISOString());
    const stale = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(stale.status, "ok");
    assert.equal(stale.signals_stored, 1);
  } finally {
    db.close();
  }
});

test("one issuer's transport failure leaves the run partial and the others complete", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  addUniverse(db, "0000000002", "BBB");
  const transport = fixtureTransport({
    submissions: { "0000000002": recentBody([{ accession: "B-1", accepted: iso(20) }]) },
    documents: { "B-1": form4Xml({ ticker: "BBB", cik: "0000000002", date: iso(21).slice(0, 10) }) }
  });
  try {
    const report = await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(report.status, "partial");
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].cik, "0000000001");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1, "the healthy issuer still stores");
    assert.match(db.prepare("SELECT error FROM backfill_runs").get().error, /AAA/);
  } finally {
    db.close();
  }
});

test("a later nightly refetch keeps the calibration mark on the stored row", async () => {
  const db = liveDb();
  addUniverse(db, "0000000001", "AAA");
  const body = recentBody([{ accession: "A-1", accepted: iso(20) }]);
  const documents = { "A-1": form4Xml({ date: iso(21).slice(0, 10) }) };
  const transport = fixtureTransport({ submissions: { "0000000001": body }, documents });
  try {
    await runBackfill(db, { sources: [form4Source], transport, now: OPEN, rawDir: null, log: noLog });
    assert.equal(db.prepare("SELECT calibration FROM signals").get().calibration, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 0, "the backfill itself opened no cohort");

    // The nightly job sees the same accession again (a manual backdated run); the row must stay
    // calibration evidence instead of flipping to a forward-only signal. Calibration only informs
    // priors and half-lives, so the forward ledger still opens no cohort for it.
    const { runDaily } = await import("../src/run-daily.js");
    db.prepare("DELETE FROM ingest_cursors").run();
    await runDaily(db, { transport, sources: [form4Source], now: OPEN, rawDir: null, trigger: "manual", log: noLog });
    const row = db.prepare("SELECT calibration, calibration_run, actor_role FROM signals").get();
    assert.equal(row.calibration, 1);
    assert.ok(row.calibration_run);
    assert.equal(row.actor_role, "Chief Executive Officer");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1, "no duplicate");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 0, "calibration opens no cohort");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_books").get().n, 0, "one signal is not a ten-name book");
  } finally {
    db.close();
  }
});
