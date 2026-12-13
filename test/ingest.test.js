import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { form4Source } from "../src/sources/form4.js";
import { startIngestRun } from "../src/repo.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday, 17:00 in New York
const WEEKEND = new Date("2026-12-12T15:00:00Z");
const HOLIDAY = new Date("2026-12-25T15:00:00Z");
const daysAgo = (days, base = OPEN) => new Date(base.getTime() - days * 86_400_000).toISOString();

const CVCO = "0000278166";
const ACCESSION = "0001628280-26-071170";
const XML = readFileSync(new URL("./fixtures/form4/sale-cvco.xml", import.meta.url), "utf8");
const MALFORMED = readFileSync(new URL("./fixtures/form4/malformed.xml", import.meta.url), "utf8");

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

function withStatus(status, message = `HTTP ${status}`) {
  return Object.assign(new Error(message), { status });
}

function feed(rows, name = "CAVCO INDUSTRIES, INC.") {
  const filled = rows.map((row) => ({ form: "4", acceptance: daysAgo(1), ...row }));
  return {
    name,
    filings: {
      recent: {
        accessionNumber: filled.map((r) => r.accession),
        form: filled.map((r) => r.form),
        acceptanceDateTime: filled.map((r) => r.acceptance),
        filingDate: filled.map((r) => r.acceptance.slice(0, 10)),
        primaryDocument: filled.map(() => "form4.xml")
      }
    }
  };
}

/** A fake SEC transport: recorded request calls, no network, no waiting. */
function fakeSec({ submissions = {}, documents = {} } = {}) {
  const calls = [];
  return {
    calls,
    async submissions(cik) {
      calls.push({ kind: "submissions", cik });
      if (!(cik in submissions)) throw withStatus(404);
      return submissions[cik];
    },
    async fetchAccession(cik, accession) {
      calls.push({ kind: "accession", cik, accession });
      if (!(accession in documents)) throw withStatus(404);
      return { xml: documents[accession], name: `${accession}.xml`, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession}/x.xml` };
    }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  const at = OPEN.toISOString();
  const add = (cik, ticker, { delisted = false } = {}) => db.prepare(`
    INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at, delisted_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?,?)`).run(cik, ticker, `${ticker} Inc`, at, at, delisted ? at : null);
  add(CVCO, "CVCO");
  return db;
}

const addUniverse = (db, cik, ticker, options = {}) => {
  const at = OPEN.toISOString();
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at, delisted_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?,?)`).run(cik, ticker, `${ticker} Inc`, at, at, options.delisted ? at : null);
};

const watch = (db, ticker) => db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?)").run(ticker, null, OPEN.toISOString());

// This suite drives the Form 4 seam only; the House source has its own suite.
const baseOptions = (transport, over = {}) => ({ transport, sources: [form4Source], now: OPEN, rawDir: null, trigger: "manual", ...over });

test("one ingest run stores a fetched filing as a live signal and advances the cursor", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "ok");
    assert.equal(report.filings_fetched, 1);
    assert.equal(report.signals_stored, 1);
    assert.equal(report.rejects, 0);

    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.source, "live");
    assert.equal(signal.ticker, "CVCO");
    assert.equal(signal.accession, ACCESSION);
    assert.equal(signal.row_key, `${ACCESSION}|non_derivative|0`);

    const inbox = db.prepare("SELECT * FROM filings_inbox").get();
    assert.equal(inbox.state, "parsed");
    const cursor = db.prepare("SELECT * FROM ingest_cursors WHERE cik = ?").get(CVCO);
    assert.equal(cursor.last_accession, ACCESSION);
    assert.ok(cursor.last_acceptance_at);

    const run = db.prepare("SELECT * FROM ingest_runs").get();
    assert.equal(run.status, "ok");
    assert.equal(run.filings_fetched, 1);
    assert.equal(run.signals_stored, 1);

    const listed = await (await fetch(`${base}/api/v1/signals?ticker=CVCO`, { headers: { "X-API-Key": currentKey() } })).json();
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].source, "live");
    assert.equal(listed.items[0].accession, ACCESSION);

    const dossier = await (await fetch(`${base}/api/v1/issuers/CVCO`, { headers: { "X-API-Key": currentKey() } })).json();
    assert.equal(dossier.source, "live");
    assert.equal(dossier.signals[0].source, "live");
    assert.ok(Number.isFinite(dossier.score.aix), "a zero-price stub still scores");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("a live filing on a mapped sector ticker gets that sector and a sector benchmark", async () => {
  const db = liveDb();
  db.prepare("UPDATE universe SET sector = 'Information technology' WHERE cik = ?").run(CVCO);
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "ok");

    const issuer = db.prepare("SELECT sector FROM issuers WHERE ticker = 'CVCO'").get();
    assert.equal(issuer.sector, "Information technology", "the universe sector lands on the stub");

    const cohort = db.prepare("SELECT sector_symbol FROM cohorts WHERE horizon_days = 5").get();
    assert.equal(cohort.sector_symbol, "XLK", "the cohort carries the mapped sector ETF");
  } finally {
    db.close();
  }
});

test("a rerun of the same window fetches nothing new and stores nothing twice", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
  try {
    await runDaily(db, baseOptions(transport));
    transport.calls.length = 0;

    const second = await runDaily(db, baseOptions(transport));
    assert.equal(second.status, "ok");
    assert.equal(second.filings_fetched, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 1);
    assert.deepEqual(transport.calls, [{ kind: "submissions", cik: CVCO }], "no accession is refetched");
  } finally {
    db.close();
  }
});

test("the cursor advances after a rejected filing so it is not fetched again", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: MALFORMED } });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "ok");
    assert.equal(report.rejects, 1);
    assert.equal(report.signals_stored, 0);
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "rejected");
    assert.equal(db.prepare("SELECT last_accession FROM ingest_cursors WHERE cik = ?").get(CVCO).last_accession, ACCESSION);

    transport.calls.length = 0;
    await runDaily(db, baseOptions(transport));
    assert.deepEqual(transport.calls, [{ kind: "submissions", cik: CVCO }]);
  } finally {
    db.close();
  }
});

test("a 404 on a selected accession is tolerated as a deletion and the run stays ok", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: {} });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "ok");
    assert.equal(report.deletions, 1);
    assert.equal(report.rejects, 0);
    const inbox = db.prepare("SELECT * FROM filings_inbox").get();
    assert.equal(inbox.state, "deleted");
    assert.match(inbox.note, /404/);
    assert.ok(inbox.deleted_at);
    assert.equal(db.prepare("SELECT last_accession FROM ingest_cursors WHERE cik = ?").get(CVCO).last_accession, ACCESSION);
  } finally {
    db.close();
  }
});

test("re-fetching a parsed accession that now 404s withdrawals its rows without failing the run", async () => {
  const db = liveDb();
  const documents = { [ACCESSION]: XML };
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents });
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await runDaily(db, baseOptions(transport));
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "parsed");

    // A backfill or rewound cursor offers the accession again; EDGAR now answers 404.
    db.prepare("DELETE FROM ingest_cursors").run();
    delete documents[ACCESSION];
    transport.calls.length = 0;
    const second = await runDaily(db, baseOptions(transport));
    assert.equal(second.status, "ok");
    assert.equal(second.deletions, 1);
    assert.deepEqual(transport.calls, [{ kind: "submissions", cik: CVCO }, { kind: "accession", cik: CVCO, accession: ACCESSION }]);

    const inbox = db.prepare("SELECT * FROM filings_inbox").get();
    assert.equal(inbox.state, "deleted");
    assert.match(inbox.note, /404/);
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.ok(signal.withdrawn_at, "the row is withdrawn from the index but kept");
    assert.equal(signal.superseded_by, null);

    const listed = await (await fetch(`${base}/api/v1/signals?ticker=CVCO`, { headers: { "X-API-Key": currentKey() } })).json();
    assert.equal(listed.items.length, 0);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("an issuer transport failure leaves its cursor alone and the run partial", async () => {
  const db = liveDb();
  addUniverse(db, "0000000002", "OTHER");
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
  const failing = {
    calls: [],
    async submissions(cik) {
      if (cik === "0000000002") throw withStatus(500);
      return transport.submissions(cik);
    },
    fetchAccession: (...args) => transport.fetchAccession(...args)
  };
  try {
    const report = await runDaily(db, baseOptions(failing));
    assert.equal(report.status, "partial");
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].cik, "0000000002");
    assert.equal(report.errors[0].stage, "issuer");
    assert.equal(db.prepare("SELECT * FROM ingest_cursors WHERE cik = ?").get("0000000002"), undefined);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1, "the healthy issuer still stores");
    assert.match(db.prepare("SELECT error FROM ingest_runs").get().error, /0000000002/);
  } finally {
    db.close();
  }
});

test("a dry run lists what would be fetched and stored without writing", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
  try {
    const report = await runDaily(db, baseOptions(transport, { dryRun: true }));
    assert.equal(report.status, "ok");
    assert.equal(report.dry_run, true);
    assert.deepEqual(report.would_fetch, [{ cik: CVCO, ticker: "CVCO", accession: ACCESSION, form: "4", accepted_at: daysAgo(1) }]);
    assert.deepEqual(transport.calls, [{ kind: "submissions", cik: CVCO }], "no accession is fetched on a dry run");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors").get().n, 0);
    const run = db.prepare("SELECT * FROM ingest_runs").get();
    assert.equal(run.dry_run, 1);
    assert.equal(run.issuers_polled, 1);
  } finally {
    db.close();
  }
});

test("a backdated run stamps started_at, finished_at and as_of from the injected clock", async () => {
  const db = liveDb();
  const when = new Date("2026-12-09T22:00:00Z"); // Wednesday, 17:00 in New York
  db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES('CVCO', '2026-12-09', 250, ?)")
    .run(when.toISOString());
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
  try {
    const report = await runDaily(db, baseOptions(transport, { now: when }));
    assert.equal(report.status, "ok");
    const run = db.prepare("SELECT * FROM ingest_runs").get();
    assert.equal(run.started_at, when.toISOString());
    assert.equal(run.finished_at, when.toISOString());
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'as_of'").get().value, when.toISOString());
  } finally {
    db.close();
  }
});

test("a skipped night does not restamp as_of", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: {}, documents: {} });
  try {
    const report = await runDaily(db, baseOptions(transport, { now: WEEKEND }));
    assert.equal(report.status, "skipped");
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'as_of'").get(), undefined);
  } finally {
    db.close();
  }
});

test("a retention failure is recorded separately and leaves the clean night ok", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [CVCO]: feed([]) }, documents: {} });
  try {
    const report = await runDaily(db, baseOptions(transport, {
      prune: () => { throw new Error("raw directory is locked"); }
    }));
    assert.equal(report.status, "ok", "a prune failure never turns a clean ingest partial");
    assert.match(report.retention_error, /locked/);
    assert.deepEqual(report.errors, [], "retention is not an issuer or stage error");
    assert.equal(db.prepare("SELECT status FROM ingest_runs").get().status, "ok");
  } finally {
    db.close();
  }
});

test("issuer errors carry an explicit stage rather than a stage name in cik", async () => {
  const db = liveDb();
  addUniverse(db, "0000000002", "OTHER");
  const transport = fakeSec({ submissions: { [CVCO]: feed([]) }, documents: {} });
  const failing = {
    calls: [],
    async submissions(cik) {
      if (cik === "0000000002") throw withStatus(500);
      return transport.submissions(cik);
    },
    fetchAccession: (...args) => transport.fetchAccession(...args)
  };
  try {
    const report = await runDaily(db, baseOptions(failing));
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].stage, "issuer");
    assert.equal(report.errors[0].cik, "0000000002");
    assert.equal(report.stages.discovery.status, "ok");
  } finally {
    db.close();
  }
});

test("a rerun over an already-materialised priced day still stamps as_of", async () => {
  const db = liveDb();
  const when = new Date("2026-12-09T22:00:00Z");
  db.prepare("INSERT INTO ledger_days(d, created_at, rules_version, priced_count) VALUES('2026-12-09', ?, 'ledger-1', 1)")
    .run(when.toISOString());
  const transport = fakeSec({ submissions: { [CVCO]: feed([]) }, documents: {} });
  try {
    const report = await runDaily(db, baseOptions(transport, { now: when }));
    assert.equal(report.status, "ok");
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'as_of'").get().value, when.toISOString());
  } finally {
    db.close();
  }
});

/** A pre-materialised priced ledger day, so the ledger stage reports a price it did not re-invent. */
function pricedLedgerDay(db, when) {
  db.prepare("INSERT INTO ledger_days(d, created_at, rules_version, priced_count) VALUES('2026-12-09', ?, 'ledger-1', 1)")
    .run(when.toISOString());
}

/** The CVCO feed with one extra issuer whose submissions always answer 500. */
function halfBrokenTransport() {
  const transport = fakeSec({ submissions: { [CVCO]: feed([]) }, documents: {} });
  return {
    calls: [],
    async submissions(cik) {
      if (cik === "0000000002") throw withStatus(500);
      return transport.submissions(cik);
    },
    fetchAccession: (...args) => transport.fetchAccession(...args)
  };
}

test("a partial night that still priced does not stamp as_of", async () => {
  const db = liveDb();
  const when = new Date("2026-12-09T22:00:00Z");
  addUniverse(db, "0000000002", "OTHER");
  pricedLedgerDay(db, when);
  try {
    const report = await runDaily(db, baseOptions(halfBrokenTransport(), { now: when }));
    assert.equal(report.status, "partial");
    assert.ok(report.ledger.priced > 0, "the ledger did price");
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'as_of'").get(), undefined);
  } finally {
    db.close();
  }
});

test("a failed night that still priced does not stamp as_of", async () => {
  const db = liveDb();
  const when = new Date("2026-12-09T22:00:00Z");
  addUniverse(db, "0000000002", "OTHER");
  db.prepare("UPDATE universe SET ticker = 'CVCO' WHERE cik = ?").run(CVCO);
  pricedLedgerDay(db, when);
  const transport = {
    async submissions() { throw withStatus(500); },
    async fetchAccession() {}
  };
  try {
    const report = await runDaily(db, baseOptions(transport, { now: when }));
    assert.equal(report.status, "failed");
    assert.ok(report.ledger.priced > 0, "the ledger did price");
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'as_of'").get(), undefined);
  } finally {
    db.close();
  }
});

test("weekend and holiday runs make no transport call and say why", async () => {
  for (const [now, reason] of [[WEEKEND, /Weekend/], [HOLIDAY, /Christmas/]]) {
    const db = liveDb();
    const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
    try {
      const report = await runDaily(db, baseOptions(transport, { now }));
      assert.equal(report.status, "skipped");
      assert.match(report.skipped_reason, reason);
      assert.deepEqual(transport.calls, []);
      assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
      assert.match(db.prepare("SELECT error FROM ingest_runs").get().error, reason);
    } finally {
      db.close();
    }
  }
});

test("an empty universe exits cheaply and says to resolve it first", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const transport = fakeSec({});
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "skipped");
    assert.match(report.skipped_reason, /universe is empty/i);
    assert.deepEqual(transport.calls, []);
  } finally {
    db.close();
  }
});

test("discovery polls the active universe plus the watchlist and skips delisted names", async () => {
  const db = liveDb();
  addUniverse(db, "0000000002", "OTHER");
  addUniverse(db, "0000000003", "DELIST", { delisted: true });
  addUniverse(db, "0000000004", "WATCH", { delisted: true });
  watch(db, "WATCH");
  const transport = fakeSec({ submissions: { [CVCO]: feed([]), "0000000002": feed([]), "0000000004": feed([]) } });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.deepEqual(transport.calls.map((c) => c.cik).sort(), ["0000000002", "0000000004", CVCO]);
    assert.equal(report.issuers_polled, 3);
  } finally {
    db.close();
  }
});

test("a fresh running job blocks a second one, a stale running job does not", async () => {
  const db = liveDb();
  try {
    startIngestRun(db, { at: new Date(OPEN.getTime() - 5 * 60_000).toISOString(), trigger: "schedule" });
    const fresh = await runDaily(db, baseOptions(fakeSec({})));
    assert.equal(fresh.status, "skipped");
    assert.match(fresh.skipped_reason, /already running/i);

    db.prepare("UPDATE ingest_runs SET started_at = ?").run(new Date(OPEN.getTime() - 3 * 3_600_000).toISOString());
    const transport = fakeSec({ submissions: { [CVCO]: feed([]) } });
    const stale = await runDaily(db, baseOptions(transport));
    assert.equal(stale.status, "ok");
    assert.equal(transport.calls.length, 1);
  } finally {
    db.close();
  }
});

test("the raw XML is written under the raw directory and recorded on the signal", async () => {
  const db = liveDb();
  const rawDir = mkdtempSync(join(tmpdir(), "farout-raw-"));
  const transport = fakeSec({ submissions: { [CVCO]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: XML } });
  try {
    await runDaily(db, baseOptions(transport, { rawDir }));
    const signal = db.prepare("SELECT raw_path FROM signals").get();
    assert.ok(signal.raw_path);
    assert.equal(readFileSync(signal.raw_path, "utf8"), XML);
    assert.match(db.prepare("SELECT raw_path FROM filings_inbox").get().raw_path, /0001628280-26-071170\.xml$/);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});
