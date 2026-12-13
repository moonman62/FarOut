import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { getMetaValue } from "../src/repo.js";
import { runDaily } from "../src/run-daily.js";
import { form4Source } from "../src/sources/form4.js";
import { ingestStatus } from "../src/ingest-status.js";

const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday, 17:00 in New York
const CVCO = "0000278166";
const OTHER = "0000000002";
const ACCESSION = "0001628280-26-071170";
const XML = readFileSync(new URL("./fixtures/form4/sale-cvco.xml", import.meta.url), "utf8");

const withStatus = (status, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });

function feed(accessions = []) {
  const accepted = new Date(OPEN.getTime() - 86_400_000).toISOString();
  return {
    filings: {
      recent: {
        accessionNumber: accessions,
        form: accessions.map(() => "4"),
        acceptanceDateTime: accessions.map(() => accepted),
        filingDate: accessions.map(() => accepted.slice(0, 10)),
        primaryDocument: accessions.map(() => "form4.xml")
      }
    }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  const at = OPEN.toISOString();
  const add = (cik, ticker) => db.prepare(`
    INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(cik, ticker, `${ticker} Inc`, at, at);
  add(CVCO, "CVCO");
  return db;
}

const options = (transport, over = {}) => ({ transport, sources: [form4Source], now: OPEN, rawDir: null, trigger: "schedule", ...over });

function throttling(transport, status = 403) {
  return {
    calls: transport.calls,
    async submissions(cik) {
      transport.calls.push({ kind: "submissions", cik });
      throw withStatus(status);
    },
    fetchAccession: (...args) => transport.fetchAccession(...args)
  };
}

function healthy({ accessions = [], documents = {} } = {}) {
  const calls = [];
  return {
    calls,
    async submissions(cik) {
      calls.push({ kind: "submissions", cik });
      return feed(accessions);
    },
    async fetchAccession(cik, accession) {
      calls.push({ kind: "accession", cik, accession });
      if (!(accession in documents)) throw withStatus(404);
      return { xml: documents[accession], name: `${accession}.xml`, url: "https://www.sec.gov/x.xml" };
    }
  };
}

test("a persistent 403 fails the run as throttled and names the resume command", async () => {
  const db = liveDb();
  const transport = throttling(healthy());
  try {
    const report = await runDaily(db, options(transport));
    assert.equal(report.status, "failed");
    assert.equal(report.throttled, true);
    assert.equal(report.resume_command, "pnpm ingest:resume");
    assert.match(report.errors[0].message, /403/);

    const run = db.prepare("SELECT * FROM ingest_runs").get();
    assert.equal(run.status, "failed");
    assert.match(run.error, /Throttled by EDGAR/);
    assert.match(run.error, /pnpm ingest:resume/);

    const until = getMetaValue(db, "ingest_throttle_until");
    assert.ok(Date.parse(until) > OPEN.getTime() + 10 * 60_000, "the cooldown is written");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_cursors").get().n, 0, "the cursor stays put");
  } finally {
    db.close();
  }
});

test("a 429 on an accession is throttling, not a tolerated deletion", async () => {
  const db = liveDb();
  const inner = healthy({ accessions: [ACCESSION], documents: { [ACCESSION]: XML } });
  const transport = {
    async submissions(cik) { return inner.submissions(cik); },
    async fetchAccession() { throw withStatus(429); }
  };
  try {
    const report = await runDaily(db, options(transport));
    assert.equal(report.status, "failed");
    assert.equal(report.throttled, true);
    assert.equal(report.deletions, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
  } finally {
    db.close();
  }
});

test("a throttled run stops polling the remaining issuers", async () => {
  const db = liveDb();
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(OTHER, "OTHER", "Other Inc", OPEN.toISOString(), OPEN.toISOString());
  const calls = [];
  const transport = {
    async submissions(cik) {
      calls.push(cik);
      throw withStatus(403);
    },
    async fetchAccession() { throw withStatus(403); }
  };
  try {
    await runDaily(db, options(transport));
    assert.deepEqual(calls, [CVCO], "the first throttle ends the discovery pass");
  } finally {
    db.close();
  }
});

test("a scheduled run inside the cooldown exits without a network call", async () => {
  const db = liveDb();
  try {
    await runDaily(db, options(throttling(healthy())));
    const later = healthy();
    const report = await runDaily(db, options(later, { now: new Date(OPEN.getTime() + 60_000) }));
    assert.equal(report.status, "skipped");
    assert.equal(report.throttled, true);
    assert.equal(report.resume_command, "pnpm ingest:resume");
    assert.match(report.skipped_reason, /Throttled by EDGAR/);
    assert.match(report.skipped_reason, /pnpm ingest:resume/);
    assert.deepEqual(later.calls, []);
  } finally {
    db.close();
  }
});

test("--resume clears the cooldown, runs now and leaves it clear", async () => {
  const db = liveDb();
  try {
    await runDaily(db, options(throttling(healthy())));
    const later = healthy();
    const report = await runDaily(db, options(later, { now: new Date(OPEN.getTime() + 60_000), resume: true }));
    assert.equal(report.status, "ok");
    assert.equal(later.calls.length, 1);
    assert.equal(getMetaValue(db, "ingest_throttle_until"), null);
  } finally {
    db.close();
  }
});

test("the status payload makes a live cooldown visible with its resume command", async () => {
  const db = liveDb();
  try {
    await runDaily(db, options(throttling(healthy())));
    const status = ingestStatus(db, { now: new Date(OPEN.getTime() + 60_000) });
    assert.equal(status.throttled, true);
    assert.equal(status.health, "throttled", "the cooldown outranks the last run's status");
    assert.ok(status.throttle_until);
    assert.equal(status.resume_command, "pnpm ingest:resume");
    assert.equal(status.last_run.status, "failed");

    const after = ingestStatus(db, { now: new Date(OPEN.getTime() + 60 * 60_000) });
    assert.equal(after.throttled, false);
    assert.equal(after.throttle_until, null);
  } finally {
    db.close();
  }
});

test("a throttled night still runs the price and ledger stages; a dry run never does", async () => {
  const db = liveDb();
  const transport = throttling(healthy());
  try {
    const report = await runDaily(db, options(transport));
    assert.ok(report.ledger, "the independent ledger stage still completed");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ledger_days").get().n, 1);
  } finally {
    db.close();
  }

  const dry = liveDb();
  try {
    const report = await runDaily(dry, options(throttling(healthy()), { dryRun: true }));
    assert.equal(report.ledger, undefined);
    assert.equal(dry.prepare("SELECT COUNT(*) n FROM ledger_days").get().n, 0);
  } finally {
    dry.close();
  }
});
