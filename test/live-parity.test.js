import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDossier } from "../src/dossier.js";
import { ingestSignal } from "../src/repo.js";
import { runDaily } from "../src/run-daily.js";
import { storeFiling } from "../src/filings.js";
import { pruneRawXml } from "../src/retention.js";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";
import { serve } from "./fixtures/live-helper.js";
import {
  ACCESSION, ACME, BETA, OPEN, baseOptions, fakeSec, feed, form4, keys, liveDb
} from "./fixtures/live-helper.js";

const key = keys();
after(() => key.cleanup());

const LATER = new Date("2026-12-10T23:00:00Z");

test("a live brief cites the ingest run that stored its evidence", async () => {
  const db = liveDb();
  const transport = fakeSec({
    submissions: { [ACME]: feed([{ accession: ACCESSION }]) },
    documents: { [ACCESSION]: form4({}) }
  });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "ok");

    const brief = buildDossier(db, "ACME", LATER).brief;
    assert.equal(brief.demo, false);
    assert.equal(brief.source, "live");
    assert.ok(brief.as_of, "a live brief is dated");
    assert.equal(brief.ingest_run.run_id, report.run_id, "the run that stored the evidence is named");
    assert.equal(brief.ingest_run.status, "ok");
    assert.equal(brief.ingest_run.started_at, report.started_at ?? brief.ingest_run.started_at);
  } finally {
    db.close();
  }
});

test("a partial run is cited as partial, never as a clean one", async () => {
  const db = liveDb({ watch: [], universe: [[ACME, "ACME"], [BETA, "BETA"]] });
  const failed = Object.assign(new Error("HTTP 500"), { status: 500 });
  const transport = fakeSec({
    submissions: { [ACME]: feed([{ accession: ACCESSION }]), [BETA]: failed },
    documents: { [ACCESSION]: form4({}) }
  });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "partial");

    const brief = buildDossier(db, "ACME", LATER).brief;
    assert.equal(brief.ingest_run.run_id, report.run_id);
    assert.equal(brief.ingest_run.status, "partial");
    assert.match(brief.unknowns.join(" "), /partial/i);
    assert.match(brief.unknowns.join(" "), new RegExp(String(report.run_id)));
  } finally {
    db.close();
  }
});

function demoRow(db, ticker, over = {}) {
  ingestSignal(db, {
    external_id: `demo-${ticker}-${Math.random()}`,
    ticker,
    lens: "insiders",
    kind: "open_market_buy",
    direction: "bullish",
    title: "Authored demo purchase",
    detail: "demo detail",
    strength: 3,
    informed_at: "2026-12-01",
    observed_at: "2026-12-02",
    source_kind: "fixture",
    source_ref: "DEMO-1",
    source_url: "https://example.com/demo-1",
    excerpt: "demo excerpt",
    provenance_quality: 0.6,
    crowding: 0.2,
    price_at_disclosure: 5,
    source: "demo",
    ...over
  });
}

async function briefFor(db, over = {}) {
  const transport = fakeSec({
    submissions: over.submissions ?? { [ACME]: feed([{ accession: ACCESSION }]) },
    documents: over.documents ?? { [ACCESSION]: form4({}) }
  });
  const report = await runDaily(db, baseOptions(transport));
  return { report, brief: buildDossier(db, "ACME", LATER).brief };
}

test("a live brief cannot cite a demo row and says how many it skipped", async () => {
  const db = liveDb();
  try {
    const { brief } = await briefFor(db);
    demoRow(db, "ACME");
    const dossier = buildDossier(db, "ACME", LATER);
    const briefAfter = dossier.brief;
    assert.ok(brief.ingest_run, "sanity: the live run is cited");
    assert.ok(dossier.signals.every((signal) => signal.source === "live"), "only live rows are scored");
    assert.match(briefAfter.provenance.map((p) => p.source_url).join(" "), /sec\.gov/);
    assert.ok(!briefAfter.provenance.some((p) => p.source_url === "https://example.com/demo-1"));
    assert.ok(!briefAfter.facts.join(" ").includes("Authored demo purchase"));
    assert.match(briefAfter.unknowns.join(" "), /1 row\(s\) from the other source mode/);
    assert.equal(briefAfter.demo, false);
    assert.equal(briefAfter.source, "live");

    const app = await serve(db);
    try {
      const viaApi = await app.call("/api/v1/issuers/ACME/brief");
      assert.equal(viaApi.status, 200);
      assert.equal(viaApi.json.source, "live");
      assert.equal(viaApi.json.demo, false);
      assert.ok(!viaApi.json.facts.join(" ").includes("Authored demo purchase"), "the API brief never cites the demo row");
      assert.match(viaApi.json.unknowns.join(" "), /other source mode/);
    } finally {
      await app.close();
    }
  } finally {
    db.close();
  }
});

test("a live brief states unpriced days for the issuer", async () => {
  const db = liveDb();
  try {
    await briefFor(db);
    db.prepare(`INSERT INTO price_unpriced_days(ticker, d, reason, recorded_at)
      VALUES('ACME','2026-12-09','no bar',?)`).run(LATER.toISOString());
    db.prepare(`INSERT INTO price_unpriced_days(ticker, d, reason, recorded_at)
      VALUES('ACME','2026-12-08','no bar',?)`).run(LATER.toISOString());

    const brief = buildDossier(db, "ACME", LATER).brief;
    assert.match(brief.unknowns.join(" "), /2 unpriced day/);
    assert.match(brief.unknowns.join(" "), /no usable close/);
  } finally {
    db.close();
  }
});

test("superseded and withdrawn rows are named as history in a live brief", async () => {
  const db = liveDb();
  const original = "0000000010-26-000051";
  const amendment = "0000000010-26-000052";
  const row = { code: "P", shares: 10_000, price: 100, date: "2026-12-09" };
  try {
    const { brief } = await briefFor(db, {
      submissions: {
        [ACME]: feed([
          { accession: original, acceptance: "2026-12-10T19:00:00.000Z" },
          { accession: amendment, form: "4/A", acceptance: "2026-12-10T21:00:00.000Z" }
        ])
      },
      documents: {
        [original]: form4({ rows: [row] }),
        [amendment]: form4({ documentType: "4/A", originalDate: "2026-12-10", rows: [row] })
      }
    });
    assert.equal(brief.demo, false);
    assert.match(brief.unknowns.join(" "), /1 superseded row/);
    assert.match(brief.unknowns.join(" "), /never sum/i);
  } finally {
    db.close();
  }
});

test("actors below the cohort floor are called out", async () => {
  const db = liveDb();
  try {
    const { brief } = await briefFor(db);
    assert.match(brief.unknowns.join(" "), /below the 5-cohort floor/);
  } finally {
    db.close();
  }
});

test("a backfilled calibration row opens no cohort and mints no alert", async () => {
  const db = liveDb();
  const oldAccession = "0000000010-25-000001";
  const newAccession = "0000000010-26-000061";
  try {
    storeFiling(db, {
      accession: oldAccession,
      cik: ACME,
      ticker: "ACME",
      formType: "4",
      filedAt: "2026-06-10T21:00:00.000Z",
      fetchedAt: OPEN.toISOString(),
      rawXml: form4({
        accepted: "2026-06-10T21:00:00.000Z",
        period: "2026-06-09",
        rows: [{ code: "P", shares: 50_000, price: 100, date: "2026-06-09" }]
      }),
      calibration: true,
      calibrationRun: 1
    });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alerts").get().n, 0, "a backfill alone alerts nobody");

    const transport = fakeSec({
      submissions: { [ACME]: feed([{ accession: newAccession }]) },
      documents: { [newAccession]: form4({}) }
    });
    await runDaily(db, baseOptions(transport));

    const cohortRows = db.prepare(`SELECT DISTINCT s.external_id, s.calibration
      FROM cohorts c JOIN signals s ON s.id = c.signal_id`).all();
    assert.ok(cohortRows.length, "the nightly opened cohorts");
    assert.ok(cohortRows.every((row) => row.calibration === 0), "no calibration row opened one");
    assert.ok(!cohortRows.some((row) => row.external_id.startsWith(oldAccession)));

    const alerts = db.prepare("SELECT * FROM alerts").all();
    assert.equal(alerts.length, 1, "only the nightly signal alerted");
    assert.equal(alerts[0].day, "2026-12-10");

    const brief = buildDossier(db, "ACME", LATER).brief;
    assert.match(brief.unknowns.join(" "), /1 calibration row/);
    assert.match(brief.unknowns.join(" "), /forward ledger/);
  } finally {
    db.close();
  }
});

/* -------------------------------------------------------------- retention */

const OLD = new Date("2026-05-26T22:00:00Z"); // a Tuesday, ~198 days before OPEN

async function ingestRaw(db, rawDir, { at = OPEN, accession = ACCESSION } = {}) {
  const transport = fakeSec({
    submissions: { [ACME]: feed([{ accession, acceptance: at.toISOString() }]) },
    documents: { [accession]: form4({ accepted: at.toISOString() }) }
  });
  await runDaily(db, { transport, now: at, rawDir, trigger: "manual" });
  const signal = db.prepare("SELECT * FROM signals WHERE accession = ?").get(accession);
  return { signal, file: signal.raw_path };
}

test("raw XML older than 90 days is pruned, but an open pick or cohort keeps its document", async () => {
  const rawDir = mkdtempSync(join(tmpdir(), "farout-raw-"));
  const db = liveDb();
  try {
    const { signal, file } = await ingestRaw(db, rawDir, { at: OLD });
    assert.ok(existsSync(file), "the raw XML was written");
    assert.ok(db.prepare("SELECT 1 FROM cohorts WHERE signal_id = ?").get(signal.id), "an open cohort cites it");

    const kept = pruneRawXml(db, { now: OPEN, rawDir });
    assert.equal(kept.pruned, 0);
    assert.equal(kept.kept, 1);
    assert.ok(existsSync(file), "an open cohort protects the document");

    db.prepare("UPDATE cohorts SET state = 'closed'").run();
    const bookId = db.prepare("INSERT INTO paper_books(d, side, rules_version, notional, created_at) VALUES('2026-05-27','long','ledger-1',100000,?)")
      .run(OPEN.toISOString()).lastInsertRowid;
    db.prepare(`INSERT INTO paper_positions(book_id, ticker, rank, aix, direction, signal_id,
      entry_date, horizon_days, state, created_at, rules_version)
      VALUES(?, 'ACME', 1, 80, 'bullish', ?, '2026-05-27', 5, 'open', ?, 'ledger-1')`)
      .run(bookId, signal.id, OPEN.toISOString());

    const stillKept = pruneRawXml(db, { now: OPEN, rawDir });
    assert.equal(stillKept.pruned, 0, "an open pick protects it too");
    assert.ok(existsSync(file));

    db.prepare("UPDATE paper_positions SET state = 'closed'").run();
    const pruned = pruneRawXml(db, { now: OPEN, rawDir });
    assert.equal(pruned.pruned, 1);
    assert.ok(!existsSync(file), "the file is gone");

    const after = db.prepare("SELECT * FROM signals WHERE id = ?").get(signal.id);
    assert.ok(after, "the signal is evidence of record");
    assert.match(after.source_url, /sec\.gov/, "the provenance URL still resolves");
    assert.ok(after.raw_pruned_at, "the prune is dated");
    assert.equal(after.raw_path, file, "the stored path stays for history");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cohorts").get().n, 2, "the ledger remains");

    const again = pruneRawXml(db, { now: OPEN, rawDir });
    assert.equal(again.pruned, 0, "a second pass is idempotent");
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("a dry run reports prunes without deleting, and young documents stay", async () => {
  const rawDir = mkdtempSync(join(tmpdir(), "farout-raw-"));
  const db = liveDb();
  try {
    const old = await ingestRaw(db, rawDir, { at: OLD });
    db.prepare("UPDATE cohorts SET state = 'closed'").run();
    db.prepare("UPDATE paper_positions SET state = 'closed'").run();
    assert.ok(existsSync(old.file));

    const dry = pruneRawXml(db, { now: OPEN, rawDir, dryRun: true });
    assert.equal(dry.pruned, 1);
    assert.ok(existsSync(old.file), "a dry run never deletes");
    const pruned = pruneRawXml(db, { now: OPEN, rawDir });
    assert.equal(pruned.pruned, 1);
    assert.ok(!existsSync(old.file));

    const recent = await ingestRaw(db, rawDir, { accession: "0000000010-26-000071" });
    const kept = pruneRawXml(db, { now: OPEN, rawDir });
    assert.equal(kept.pruned, 0, "the new document is younger than the retention window");
    assert.ok(existsSync(recent.file));
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("llms.txt and the API page explain live mode, the ledger and retention", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const app = await serve(db);
  try {
    const llms = await app.call("/llms.txt");
    assert.equal(llms.status, 200);
    assert.match(llms.text, /Live is the default/);
    assert.match(llms.text, /FAROUT_MODE=demo/);
    assert.match(llms.text, /demo: false/);
    assert.match(llms.text, /\/api\/v1\/ledger/);
    assert.match(llms.text, /90 days/);
    assert.match(llms.text, /calibration/i);
    assert.match(llms.text, /never open a forward-ledger cohort/);

    const page = await app.call("/views/api-docs.js");
    assert.equal(page.status, 200);
    assert.match(page.text, /Live mode and the ledger/);
    assert.match(page.text, /\/api\/v1\/ledger/);

    const schema = await app.call("/openapi.json");
    assert.equal(schema.status, 200);
    assert.ok(schema.json.paths["/api/v1/ledger"]);
    assert.ok(schema.json.paths["/api/v1/ledger/cohorts"]);
    assert.ok(schema.json.components.schemas.LedgerSummary);
  } finally {
    await app.close();
    db.close();
  }
});

/* --------------------------------------------------------------- ledger */

const dayAt = (offset) => new Date(Date.parse("2026-01-01T00:00:00Z") + offset * 86_400_000).toISOString().slice(0, 10);

function addLedgerDays(db, count, start = 0) {
  const insert = db.prepare("INSERT INTO ledger_days(d, created_at, rules_version) VALUES(?,?,'ledger-1')");
  for (let i = start; i < start + count; i++) insert.run(dayAt(i), LATER.toISOString());
}

function addPassingLedger(db, cohorts = 150) {
  const createdAt = LATER.toISOString();
  const insert = db.prepare(`INSERT INTO cohorts(row_key, ticker, direction, kind, observed_at,
    entry_date, entry_close, horizon_days, exit_date, exit_close, state, created_at, aix,
    rules_version, excess_return) VALUES(?,?,'bullish','open_market_buy',?,?,100,5,?,101,'closed',?,?,'ledger-1',?)`);
  for (let i = 0; i < cohorts; i++) {
    insert.run(`rk-${i}`, "ACME", dayAt(i), dayAt(i + 1), dayAt(i + 6), createdAt, i + 1, (i + 1) / 10_000);
  }
  const bookId = db.prepare("INSERT INTO paper_books(d, side, rules_version, notional, created_at) VALUES(?, 'long', 'ledger-1', 100000, ?)")
    .run(dayAt(0), createdAt).lastInsertRowid;
  db.prepare(`INSERT INTO paper_positions(book_id, ticker, rank, aix, direction, entry_date,
    entry_close, horizon_days, exit_date, exit_close, state, created_at, issuer_return, excess_return,
    rules_version) VALUES(?, 'ACME', 1, 80, 'bullish', ?, 1, 5, ?, 1.1, 'closed', ?, 0.1, 0.05, 'ledger-1')`)
    .run(bookId, dayAt(0), dayAt(6), createdAt);
}

test("an agent reads the ledger books, cohorts and the pre-registered success read", async () => {
  const db = liveDb({ watch: [], universe: [] });
  const app = await serve(db);
  try {
    const empty = await app.call("/api/v1/ledger");
    assert.equal(empty.status, 200);
    assert.equal(empty.json.source, "live");
    assert.equal(empty.json.demo, false);
    assert.equal(empty.json.methodology_version, "aix-2");
    assert.equal(empty.json.success_read.status, "pending");
    assert.equal(empty.json.success_read.ready, false);
    assert.equal(empty.json.success_read.thresholds.length, 5);
    assert.equal(empty.json.kill_clock.triggered, false);

    addLedgerDays(db, 60);
    addPassingLedger(db);

    const full = await app.call("/api/v1/ledger");
    assert.equal(full.json.success_read.status, "pass");
    assert.equal(full.json.success_read.ready, true);
    assert.equal(full.json.success_read.met_count, 5);
    assert.equal(full.json.counts.cohorts.closed, 150);
    assert.equal(full.json.kill_clock.triggered, false);

    const books = await app.call("/api/v1/ledger/books");
    assert.equal(books.status, 200);
    assert.equal(books.json.source, "live");
    assert.equal(books.json.books.length, 1);
    assert.ok(books.json.books[0].positions.length >= 1);
    assert.equal((await app.call("/api/v1/ledger/books?side=short")).json.books.length, 0);

    const cohorts = await app.call("/api/v1/ledger/cohorts?state=closed&horizon=5&limit=2");
    assert.equal(cohorts.status, 200);
    assert.equal(cohorts.json.cohorts.length, 2);
    assert.ok(cohorts.json.cohorts.every((row) => row.state === "closed" && row.horizon_days === 5));
    assert.equal((await app.call("/api/v1/ledger/cohorts?state=open")).json.cohorts.length, 0);

    addLedgerDays(db, 60, 60);
    const later = await app.call("/api/v1/ledger");
    assert.equal(later.json.kill_clock.elapsed_days, 120);
    assert.equal(later.json.kill_clock.reached, true);
    assert.equal(later.json.kill_clock.triggered, false, "a passing read survives the clock");
  } finally {
    await app.close();
    db.close();
  }
});

test("a due success read misses while short and the kill clock triggers", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const app = await serve(db);
  try {
    addLedgerDays(db, 61);
    const due = await app.call("/api/v1/ledger");
    assert.equal(due.json.success_read.ready, true);
    assert.equal(due.json.success_read.status, "miss");
    assert.ok(due.json.success_read.thresholds.some((threshold) => !threshold.met));
    assert.equal(due.json.kill_clock.triggered, false);

    addLedgerDays(db, 59, 61);
    const killed = await app.call("/api/v1/ledger");
    assert.equal(killed.json.kill_clock.triggered, true);
  } finally {
    await app.close();
    db.close();
  }
});

test("a demo desk answers an empty ledger but stays demo", async () => {
  const db = openDb(":memory:");
  seed(db, { now: new Date("2026-12-10T00:00:00Z") });
  const app = await serve(db);
  try {
    const res = await app.call("/api/v1/ledger");
    assert.equal(res.status, 200);
    assert.equal(res.json.demo, true);
    assert.equal(res.json.source, "demo");
    assert.equal(res.json.available, false);
    assert.equal(res.json.success_read.status, "pending");
    assert.equal(res.json.counts.cohorts.closed, 0);
  } finally {
    await app.close();
    db.close();
  }
});
