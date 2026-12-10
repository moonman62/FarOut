import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { LIVE_METHODOLOGY_VERSION, METHODOLOGY_VERSION } from "./config.js";

const SCHEMA = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

// Columns added after v0.1. Existing demo databases get them on next open.
const SIGNAL_COLUMNS = {
  source: "TEXT NOT NULL DEFAULT 'demo' CHECK (source IN ('demo','live'))",
  as_of: "TEXT",
  superseded_by: "TEXT",
  withdrawn_at: "TEXT",
  row_key: "TEXT",
  co_owner_json: "TEXT NOT NULL DEFAULT '[]'",
  accession: "TEXT",
  table: "TEXT",
  row_index: "INTEGER",
  document_type: "TEXT",
  plan_flag: "INTEGER NOT NULL DEFAULT 0",
  timeliness: "TEXT",
  raw_path: "TEXT",
  shares: "REAL",
  price_usd: "REAL",
  value_usd: "REAL",
  price_fallback: "INTEGER NOT NULL DEFAULT 0"
};

// Columns added to the inbox after ticket 03 drafted it. The amendment columns let a 4/A be
// matched to the filing it restates; `deleted_at` dates a tolerated post-acceptance deletion.
const INBOX_COLUMNS = {
  note: "TEXT",
  document_url: "TEXT",
  period_of_report: "TEXT",
  original_submission_date: "TEXT",
  deleted_at: "TEXT"
};

// Columns added to alerts by the live watchlist rule. Existing demo alerts keep a NULL `day`, so
// the partial uniqueness guard never collides with the authored fixtures.
const ALERT_COLUMNS = {
  day: "TEXT",
  count: "INTEGER NOT NULL DEFAULT 1",
  source_url: "TEXT",
  amends_accession: "TEXT"
};

function addMissingColumns(db) {
  const have = new Set(db.prepare("PRAGMA table_info(signals)").all().map((row) => row.name));
  for (const [column, ddl] of Object.entries(SIGNAL_COLUMNS)) {
    if (have.has(column)) continue;
    db.exec(`ALTER TABLE signals ADD COLUMN ${column === "table" ? '"table"' : column} ${ddl}`);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_signals_row_key ON signals(row_key) WHERE row_key IS NOT NULL");
  db.exec("CREATE INDEX IF NOT EXISTS idx_signals_accession ON signals(accession) WHERE accession IS NOT NULL");

  const inboxHave = new Set(db.prepare("PRAGMA table_info(filings_inbox)").all().map((row) => row.name));
  for (const [column, ddl] of Object.entries(INBOX_COLUMNS)) {
    if (inboxHave.has(column)) continue;
    db.exec(`ALTER TABLE filings_inbox ADD COLUMN ${column} ${ddl}`);
  }

  const alertHave = new Set(db.prepare("PRAGMA table_info(alerts)").all().map((row) => row.name));
  for (const [column, ddl] of Object.entries(ALERT_COLUMNS)) {
    if (alertHave.has(column)) continue;
    db.exec(`ALTER TABLE alerts ADD COLUMN ${column} ${ddl}`);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_ticker_day ON alerts(ticker, day) WHERE day IS NOT NULL");
}

// Live mode can watch a resolved universe name before an issuer row exists, so the
// original issuer FK on watchlist has to go. Rebuild the table when an older DB still has it.
function detachWatchlistFromIssuers(db) {
  if (!db.prepare("PRAGMA foreign_key_list(watchlist)").all().length) return;
  db.exec("BEGIN");
  try {
    db.exec("ALTER TABLE watchlist RENAME TO watchlist_fk_old");
    db.exec("CREATE TABLE watchlist (ticker TEXT PRIMARY KEY, note TEXT, created_at TEXT NOT NULL)");
    db.exec("INSERT INTO watchlist(ticker, note, created_at) SELECT ticker, note, created_at FROM watchlist_fk_old");
    db.exec("DROP TABLE watchlist_fk_old");
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function initMetadata(db, mode) {
  const live = mode === "live";
  const seed = (key, value) => db.prepare("INSERT OR IGNORE INTO meta(key, value) VALUES(?, ?)").run(key, value);
  seed("demo", live ? "false" : "true");
  seed("source", live ? "live" : "demo");
  seed("methodology_version", live ? LIVE_METHODOLOGY_VERSION : METHODOLOGY_VERSION);
  // A live database opened by an older build may still carry `aix-1`. Scoring is per mode, so the
  // stored version is corrected here; the demo desk is never touched.
  if (live) {
    db.prepare("UPDATE meta SET value = ? WHERE key = 'methodology_version' AND value <> ?")
      .run(LIVE_METHODOLOGY_VERSION, LIVE_METHODOLOGY_VERSION);
  }
}

export function openDb(path = ":memory:", { mode = "demo" } = {}) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA);
  addMissingColumns(db);
  detachWatchlistFromIssuers(db);
  initMetadata(db, mode);
  return db;
}

export function getMeta(db, key) {
  return db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
}

export function setMeta(db, key, value) {
  db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}

// Transactions nest through savepoints, so a caller can wrap a unit of work (an issuer's
// discovery pass) around callees that already open their own transaction (storeFiling).
// Depth is per connection: two open databases are independent.
const DEPTHS = new WeakMap();

export function transaction(db, fn) {
  const depth = DEPTHS.get(db) ?? 0;
  const savepoint = `farout_sp_${depth}`;
  db.exec(depth === 0 ? "BEGIN" : `SAVEPOINT ${savepoint}`);
  DEPTHS.set(db, depth + 1);
  const settle = () => { if (depth === 0) DEPTHS.delete(db); else DEPTHS.set(db, depth); };
  try {
    const out = fn();
    db.exec(depth === 0 ? "COMMIT" : `RELEASE ${savepoint}`);
    settle();
    return out;
  } catch (err) {
    try {
      db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    } finally {
      settle();
    }
    throw err;
  }
}
