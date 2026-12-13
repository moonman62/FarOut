import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { LEDGER_RULES_VERSION, LIVE_METHODOLOGY_VERSION, METHODOLOGY_VERSION } from "./config.js";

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
  price_fallback: "INTEGER NOT NULL DEFAULT 0",
  ingest_run_id: "INTEGER",
  raw_pruned_at: "TEXT",
  calibration: "INTEGER NOT NULL DEFAULT 0 CHECK (calibration IN (0,1))",
  calibration_run: "INTEGER",
  actor_role: "TEXT"
};

// Columns added to the inbox after ticket 03 drafted it. The amendment columns let a 4/A be
// matched to the filing it restates; `deleted_at` dates a tolerated post-acceptance deletion.
const INBOX_COLUMNS = {
  note: "TEXT",
  raw_sha256: "TEXT",
  document_url: "TEXT",
  period_of_report: "TEXT",
  original_submission_date: "TEXT",
  deleted_at: "TEXT",
  raw_pruned_at: "TEXT"
};

// Columns added to alerts by the live watchlist rule. Existing demo alerts keep a NULL `day`, so
// the partial uniqueness guard never collides with the authored fixtures.
const ALERT_COLUMNS = {
  day: "TEXT",
  count: "INTEGER NOT NULL DEFAULT 1",
  source_url: "TEXT",
  amends_accession: "TEXT",
  run_id: "INTEGER"
};

// Columns added to the ledger tables after ticket 08 drafted them: the provenance of the source
// row, the sector benchmark leg, the cost/version the row was opened under, and the correction
// markers. Economic columns are written once at fill/close; only the markers move afterwards.
const COHORT_COLUMNS = {
  accession: "TEXT",
  aix: "INTEGER",
  cost_rate: "REAL NOT NULL DEFAULT 0.0015",
  rules_version: "TEXT",
  sector_symbol: "TEXT",
  sector_entry_close: "REAL",
  sector_exit_close: "REAL",
  sector_return: "REAL",
  sector_excess_return: "REAL",
  superseded_at: "TEXT",
  superseded_by: "TEXT"
};

const POSITION_COLUMNS = {
  accession: "TEXT",
  direction: "TEXT",
  exit_date: "TEXT",
  exit_close: "REAL",
  benchmark_symbol: "TEXT",
  benchmark_entry: "REAL",
  benchmark_exit: "REAL",
  issuer_return: "REAL",
  benchmark_return: "REAL",
  excess_return: "REAL",
  cost_rate: "REAL NOT NULL DEFAULT 0.0015",
  rules_version: "TEXT",
  sector_symbol: "TEXT",
  sector_entry_close: "REAL",
  sector_exit_close: "REAL",
  sector_return: "REAL",
  sector_excess_return: "REAL",
  superseded_at: "TEXT",
  superseded_by: "TEXT"
};

const OUTCOME_COLUMNS = {
  benchmark_symbol: "TEXT",
  sector_symbol: "TEXT",
  sector_return: "REAL",
  sector_excess_return: "REAL",
  rules_version: "TEXT"
};

function addColumns(db, table, columns) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  for (const [column, ddl] of Object.entries(columns)) {
    if (have.has(column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

function addMissingColumns(db) {
  const have = new Set(db.prepare("PRAGMA table_info(signals)").all().map((row) => row.name));
  for (const [column, ddl] of Object.entries(SIGNAL_COLUMNS)) {
    if (have.has(column)) continue;
    db.exec(`ALTER TABLE signals ADD COLUMN ${column === "table" ? '"table"' : column} ${ddl}`);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_signals_row_key ON signals(row_key) WHERE row_key IS NOT NULL");
  db.exec("CREATE INDEX IF NOT EXISTS idx_signals_accession ON signals(accession) WHERE accession IS NOT NULL");
  db.exec("CREATE INDEX IF NOT EXISTS idx_signals_calibration ON signals(calibration, observed_at) WHERE calibration = 1");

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

  addColumns(db, "cohorts", COHORT_COLUMNS);
  addColumns(db, "paper_positions", POSITION_COLUMNS);
  addColumns(db, "outcomes", OUTCOME_COLUMNS);
  db.exec("CREATE INDEX IF NOT EXISTS idx_cohorts_signal ON cohorts(signal_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_positions_state ON paper_positions(state, entry_date)");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_cohort ON outcomes(cohort_id, horizon_days) WHERE cohort_id IS NOT NULL");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_position ON outcomes(position_id, horizon_days) WHERE position_id IS NOT NULL");

  // The trigger label landed after the backfill run table itself.
  const backfillHave = new Set(db.prepare("PRAGMA table_info(backfill_runs)").all().map((row) => row.name));
  if (!backfillHave.has("trigger")) db.exec("ALTER TABLE backfill_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'manual'");

  // Per-stage timings landed after the run table; the status payload reads them back.
  const runHave = new Set(db.prepare("PRAGMA table_info(ingest_runs)").all().map((row) => row.name));
  if (!runHave.has("stages_json")) db.exec("ALTER TABLE ingest_runs ADD COLUMN stages_json TEXT");
}

// Live mode can watch a resolved universe name before an issuer row exists, so the
// original issuer FK on watchlist has to go. Rebuild the table when an older DB still has it.
function detachWatchlistFromIssuers(db) {
  if (!db.prepare("PRAGMA foreign_key_list(watchlist)").all().length) return;
  transaction(db, () => {
    db.exec("ALTER TABLE watchlist RENAME TO watchlist_fk_old");
    db.exec("CREATE TABLE watchlist (ticker TEXT PRIMARY KEY, note TEXT, created_at TEXT NOT NULL)");
    db.exec("INSERT INTO watchlist(ticker, note, created_at) SELECT ticker, note, created_at FROM watchlist_fk_old");
    db.exec("DROP TABLE watchlist_fk_old");
  });
}

function initMetadata(db, mode) {
  const live = mode === "live";
  const seed = (key, value) => db.prepare("INSERT OR IGNORE INTO meta(key, value) VALUES(?, ?)").run(key, value);
  seed("demo", live ? "false" : "true");
  seed("source", live ? "live" : "demo");
  seed("methodology_version", live ? LIVE_METHODOLOGY_VERSION : METHODOLOGY_VERSION);
  seed("ledger_rules_version", LEDGER_RULES_VERSION);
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
