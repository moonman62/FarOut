// An older live database carries a `signals.lens` CHECK from before the futures lens. Opening it
// widens the CHECK without losing rows and without pointing the children at the renamed table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";

const LEGACY = `
  CREATE TABLE issuers (ticker TEXT PRIMARY KEY, name TEXT NOT NULL, sector TEXT NOT NULL,
    industry TEXT NOT NULL, cik TEXT NOT NULL, market_cap REAL NOT NULL, float_shares REAL NOT NULL,
    avg_volume REAL NOT NULL, price REAL NOT NULL, price_5d_ago REAL NOT NULL, description TEXT NOT NULL,
    float_fetched_at TEXT);
  CREATE TABLE signals (id INTEGER PRIMARY KEY AUTOINCREMENT, external_id TEXT NOT NULL,
    ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE, actor_id TEXT,
    lens TEXT NOT NULL CHECK (lens IN ('insiders','disclosures','positioning')), kind TEXT NOT NULL,
    direction TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, strength INTEGER NOT NULL,
    informed_at TEXT NOT NULL, observed_at TEXT NOT NULL, source_kind TEXT NOT NULL,
    source_ref TEXT NOT NULL, source_url TEXT NOT NULL,
    source_id TEXT NOT NULL DEFAULT 'sec-form4', excerpt TEXT NOT NULL, provenance_quality REAL NOT NULL,
    crowding REAL NOT NULL, price_at_disclosure REAL NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    source TEXT NOT NULL DEFAULT 'demo', row_key TEXT);
  CREATE TABLE alert_children (id INTEGER PRIMARY KEY AUTOINCREMENT,
    signal_id INTEGER REFERENCES signals(id) ON DELETE SET NULL);
`;

const SIGNAL = (lens) => ({
  external_id: "X1", ticker: "AAA", lens, kind: "open_market_buy", direction: "bullish",
  title: "t", detail: "d", strength: 3, informed_at: "2026-12-01",
  observed_at: "2026-12-02T12:00:00.000Z", source_kind: "form4", source_ref: "r",
  source_url: "https://example.test/r", excerpt: "{}", provenance_quality: 1, crowding: 0
});

test("opening an older database widens the lens check and keeps rows and child references", () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-lens-"));
  const path = join(dir, "old.db");
  try {
    const legacy = new DatabaseSync(path);
    legacy.exec(LEGACY);
    legacy.exec("INSERT INTO issuers VALUES ('AAA','Alpha','Tech','Software','1',1000,1000,1000,10,9,'d',NULL)");
    legacy.exec(`INSERT INTO signals(external_id, ticker, lens, kind, direction, title, detail, strength,
      informed_at, observed_at, source_kind, source_ref, source_url, excerpt, provenance_quality,
      crowding, price_at_disclosure) VALUES ('X1','AAA','insiders','open_market_buy','bullish','t','d',3,
      '2026-12-01','2026-12-02T12:00:00.000Z','form4','r','https://example.test/r','{}',1,0,10)`);
    legacy.exec("INSERT INTO alert_children(signal_id) VALUES (1)");
    legacy.close();

    const db = openDb(path, { mode: "live" });
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM signals").get().n, 1, "the row survives the rebuild");
      const children = db.prepare("PRAGMA foreign_key_list(alert_children)").all();
      assert.equal(children[0].table, "signals", "the child still points at signals");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alert_children WHERE signal_id = 1").get().n, 1);
      db.prepare(`INSERT INTO signals(external_id, ticker, lens, kind, direction, title, detail, strength,
        informed_at, observed_at, source_kind, source_ref, source_url, excerpt, provenance_quality,
        crowding, price_at_disclosure) VALUES ('X2','AAA','futures','notice_unstopped','bullish','t','d',2,
        '2026-12-09','2026-12-10T12:00:00.000Z','comex','r','https://example.test/r','{}',0.95,0,0)`).run();
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM signals WHERE lens = 'futures'").get().n, 1);
    } finally {
      db.close();
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows may hold the WAL briefly */ }
  }
});

test("a database already carrying the widened check is left alone", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'signals'").get().sql;
    assert.ok(sql.includes("'futures'"));
  } finally {
    db.close();
  }
});

export { SIGNAL };
