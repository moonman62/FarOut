// schema.sql and the additive migration must agree on `run_id`/`ingest_run_id`: both carry bare
// integers. A fresh database and a migrated one are checked the same way.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";

const runColumns = (db, table) =>
  db.prepare(`PRAGMA foreign_key_list(${table})`).all().filter((row) => row.from === "run_id" || row.from === "ingest_run_id");

function seedRunAndSignal(db) {
  const at = "2026-12-10T22:00:00.000Z";
  db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,price,price_5d_ago,description)
    VALUES('AAA','A Co','Software','Testing','1',1,1,1,10,10,'x')`).run();
  db.prepare("INSERT INTO ingest_runs(started_at) VALUES(?)").run(at);
  db.prepare(`INSERT INTO signals(external_id, ticker, lens, kind, direction, title, detail, strength,
    informed_at, observed_at, source_kind, source_ref, source_url, excerpt, provenance_quality, crowding,
    price_at_disclosure, ingest_run_id)
    VALUES('S-1','AAA','insiders','open_market_buy','bullish','t','d',3,
      '2026-12-09','2026-12-10','sec_form4','r','https://www.sec.gov/x','e',1,0.1,10,1)`).run();
  db.prepare("INSERT INTO alerts(ticker, level, title, body, created_at, day, run_id) VALUES('AAA','high','t','b',?, '2026-12-10', 1)").run(at);
}

function assertBareAndDurable(db) {
  assert.deepEqual(runColumns(db, "signals"), [], "signals.ingest_run_id carries no FK");
  assert.deepEqual(runColumns(db, "alerts"), [], "alerts.run_id carries no FK");
  seedRunAndSignal(db);
  db.prepare("DELETE FROM ingest_runs").run();
  assert.equal(db.prepare("SELECT ingest_run_id FROM signals").get().ingest_run_id, 1);
  assert.equal(db.prepare("SELECT run_id FROM alerts").get().run_id, 1);
}

test("a fresh database and a migrated one agree: bare run ids, durable across a run delete", () => {
  const fresh = openDb(":memory:", { mode: "live" });
  try {
    assertBareAndDurable(fresh);
  } finally {
    fresh.close();
  }

  const dir = mkdtempSync(join(tmpdir(), "farout-runid-"));
  const file = join(dir, "old.db");
  try {
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE issuers (ticker TEXT PRIMARY KEY, name TEXT NOT NULL, sector TEXT NOT NULL,
        industry TEXT NOT NULL, cik TEXT NOT NULL, market_cap REAL NOT NULL, float_shares REAL NOT NULL,
        avg_volume REAL NOT NULL, price REAL NOT NULL, price_5d_ago REAL NOT NULL, description TEXT NOT NULL,
        tag_json TEXT NOT NULL DEFAULT '[]', analyst_coverage INTEGER NOT NULL DEFAULT 0,
        social_heat REAL NOT NULL DEFAULT 0);
      CREATE TABLE ingest_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL,
        finished_at TEXT, status TEXT NOT NULL DEFAULT 'running', trigger TEXT NOT NULL DEFAULT 'schedule',
        dry_run INTEGER NOT NULL DEFAULT 0, issuers_polled INTEGER NOT NULL DEFAULT 0,
        filings_fetched INTEGER NOT NULL DEFAULT 0, signals_stored INTEGER NOT NULL DEFAULT 0,
        rejects INTEGER NOT NULL DEFAULT 0, error TEXT);
      CREATE TABLE signals (id INTEGER PRIMARY KEY AUTOINCREMENT, external_id TEXT NOT NULL UNIQUE,
        ticker TEXT NOT NULL, actor_id TEXT, lens TEXT NOT NULL, kind TEXT NOT NULL, direction TEXT NOT NULL,
        title TEXT NOT NULL, detail TEXT NOT NULL, strength INTEGER NOT NULL, informed_at TEXT NOT NULL,
        observed_at TEXT NOT NULL, source_kind TEXT NOT NULL, source_ref TEXT NOT NULL, source_url TEXT NOT NULL,
        excerpt TEXT NOT NULL, provenance_quality REAL NOT NULL, crowding REAL NOT NULL,
        price_at_disclosure REAL NOT NULL, cluster_key TEXT, status TEXT NOT NULL DEFAULT 'open');
      CREATE TABLE alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, ticker TEXT NOT NULL, signal_id INTEGER,
        level TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT);
    `);
    old.close();

    const migrated = openDb(file, { mode: "live" });
    try {
      assertBareAndDurable(migrated);
    } finally {
      migrated.close();
    }
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(`${file}${suffix}`)) rmSync(`${file}${suffix}`); } catch { /* locks */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
