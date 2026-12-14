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
  asset: "TEXT",
  relationship: "TEXT",
  committee_fit: "INTEGER NOT NULL DEFAULT 0 CHECK (committee_fit IN (0,1))",
  amount_low: "REAL",
  amount_high: "REAL",
  strength_model: "TEXT",
  band_cap: "INTEGER",
  band_unknown: "INTEGER",
  band_tiers_json: "TEXT",
  relationship_discount: "REAL",
  half_life_days: "REAL",
  publication_date: "TEXT NOT NULL DEFAULT ''",
  settlement_date: "TEXT",
  ratio: "REAL",
  days_to_cover: "REAL",
  days_to_cover_state: "TEXT",
  ratio_tiers_json: "TEXT",
  // A signal readable before its contract's delivery window: the anticipation, not the event.
  anticipatory: "INTEGER NOT NULL DEFAULT 0",
  notification_date: "TEXT",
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
  actor_role: "TEXT",
  source_id: "TEXT NOT NULL DEFAULT 'sec-form4'",
  provenance_floor: "REAL",
  reliability_discount: "REAL",
  eligibility_rule: "TEXT",
  expected_move: "REAL",
  lag_kind: "TEXT"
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
  ocr_attempts: "INTEGER NOT NULL DEFAULT 0",
  ocr_confidence: "REAL",
  raw_pruned_at: "TEXT",
  source_id: "TEXT NOT NULL DEFAULT 'sec-form4'",
  provenance_floor: "REAL",
  subject: "TEXT"
};

// Ticket 05 identity: an unresolved actor is a queue state, not a different table, and the member
// fields are the official-list answer once a human resolves it.
const ACTOR_COLUMNS = {
  status: "TEXT NOT NULL DEFAULT 'resolved' CHECK (status IN ('resolved','unresolved'))",
  chamber: "TEXT",
  state: "TEXT",
  district: "TEXT",
  bioguide_id: "TEXT",
  queue_reason: "TEXT",
  resolved_at: "TEXT"
};

const MEMBER_COLUMNS = {
  committees: "TEXT NOT NULL DEFAULT '[]'"
};

// Ticket 10: the SEC shares-outstanding float proxy is cached with the date it was fetched. The
// float itself already exists; only the age marker is new.
const ISSUER_COLUMNS = {
  float_fetched_at: "TEXT",
  // A contract is a subject but not an issuer. The check is app-side because SQLite cannot add one
  // to an existing table; the default keeps every older row an issuer.
  subject_class: "TEXT NOT NULL DEFAULT 'issuer'",
  contract_root: "TEXT",
  contract_month: "TEXT",
  contract_first_notice_day: "TEXT"
};

const QUEUE_COLUMNS = {
  identity_key: "TEXT"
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
  db.exec("CREATE INDEX IF NOT EXISTS idx_signals_amendment_match ON signals(actor_id, asset, informed_at)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_signals_calibration ON signals(calibration, observed_at) WHERE calibration = 1");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_signals_source_external ON signals(source_id, external_id)");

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

  addColumns(db, "issuers", ISSUER_COLUMNS);
  addColumns(db, "actors", ACTOR_COLUMNS);
  addColumns(db, "members", MEMBER_COLUMNS);
  addColumns(db, "identity_queue", QUEUE_COLUMNS);
  db.exec("CREATE INDEX IF NOT EXISTS idx_identity_queue_state ON identity_queue(state, created_at DESC)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_member_committees_comcode ON member_committees(comcode)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_actors_identity_status ON actors(status)");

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

  // Ticket 02: a source can withdraw a document as unreadable without a parse failure, and the
  // cursors are keyed per source so a source without a CIK still keeps its own position.
  // Ticket 03: the inbox is keyed per source and accepts a CIK-less source, so `cik` is nullable
  // and the source's own cursor subject is stored beside it.
  rebuildInbox(db);
  rebuildCursorPrimaryKey(db);
  rebuildBackfillProgressPrimaryKey(db);
}

const INBOX_DDL = `
  CREATE TABLE filings_inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id TEXT NOT NULL DEFAULT 'sec-form4',
    accession TEXT NOT NULL,
    cik TEXT,
    subject TEXT,
    ticker TEXT,
    form_type TEXT NOT NULL,
    filed_at TEXT,
    fetched_at TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'fetched' CHECK (state IN ('fetched','parsed','needs_ocr','rejected','superseded','deleted')),
    provenance_floor REAL,
    reject_reason TEXT,
    note TEXT,
    raw_path TEXT,
    raw_sha256 TEXT,
    document_url TEXT,
    period_of_report TEXT,
    original_submission_date TEXT,
    superseded_by TEXT,
    amendment_of TEXT,
    deleted_at TEXT,
    raw_pruned_at TEXT,
    UNIQUE (source_id, accession)
  )`;

/**
 * Rebuild the inbox when it predates a source-keyed one: an older CHECK refuses `needs_ocr`, an
 * older key is `accession` alone, and an older `cik` is NOT NULL. One rebuild covers all three and
 * keeps every row.
 */
function rebuildInbox(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'filings_inbox'").get()?.sql ?? "";
  if (!sql) return;
  const columns = tableColumns(db, "filings_inbox");
  const keyed = /UNIQUE\s*\(\s*source_id\s*,\s*accession\s*\)/i.test(sql);
  const cik = columns.find((column) => column.name === "cik");
  if (sql.includes("needs_ocr") && keyed && cik && cik.notnull === 0) return;
  transaction(db, () => {
    db.exec("ALTER TABLE filings_inbox RENAME TO filings_inbox_state_old");
    db.exec(INBOX_DDL);
    const next = new Set(tableColumns(db, "filings_inbox").map((column) => column.name));
    const shared = columns.map((column) => column.name)
      .filter((name) => name !== "id" && next.has(name))
      .join(", ");
    if (shared) {
      db.exec(`INSERT INTO filings_inbox(${shared}) SELECT ${shared} FROM filings_inbox_state_old`);
    }
    db.exec("DROP TABLE filings_inbox_state_old");
    db.exec("CREATE INDEX IF NOT EXISTS idx_inbox_state ON filings_inbox(state, fetched_at DESC)");
  });
}

const CURSOR_DDL = `
  CREATE TABLE ingest_cursors (
    source_id TEXT NOT NULL DEFAULT 'sec-form4',
    cik TEXT NOT NULL,
    last_accession TEXT,
    last_acceptance_at TEXT,
    updated_at TEXT NOT NULL,
    tolerated_deletion_at TEXT,
    PRIMARY KEY (source_id, cik)
  )`;

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all();
}

/** Re-key the cursor table to (source_id, subject) when an older one is keyed on the subject only. */
function rebuildCursorPrimaryKey(db) {
  const columns = tableColumns(db, "ingest_cursors");
  if (!columns.length) return;
  const key = columns.filter((column) => column.pk > 0).map((column) => column.name);
  if (key.length === 2 && key.includes("source_id")) return;
  transaction(db, () => {
    db.exec("ALTER TABLE ingest_cursors RENAME TO ingest_cursors_old");
    db.exec(CURSOR_DDL);
    db.exec(`INSERT INTO ingest_cursors(source_id, cik, last_accession, last_acceptance_at, updated_at, tolerated_deletion_at)
      SELECT 'sec-form4', cik, last_accession, last_acceptance_at, updated_at, tolerated_deletion_at FROM ingest_cursors_old`);
    db.exec("DROP TABLE ingest_cursors_old");
  });
}

function rebuildBackfillProgressPrimaryKey(db) {
  const columns = tableColumns(db, "backfill_progress");
  if (!columns.length) return;
  const key = columns.filter((column) => column.pk > 0).map((column) => column.name);
  if (key.length === 2 && key.includes("source_id")) return;
  transaction(db, () => {
    db.exec("ALTER TABLE backfill_progress RENAME TO backfill_progress_old");
    db.exec(`CREATE TABLE backfill_progress (
      source_id TEXT NOT NULL DEFAULT 'sec-form4',
      cik TEXT NOT NULL,
      pages_done INTEGER NOT NULL DEFAULT 0,
      filings_seen INTEGER NOT NULL DEFAULT 0,
      filings_fetched INTEGER NOT NULL DEFAULT 0,
      signals_stored INTEGER NOT NULL DEFAULT 0,
      rejects INTEGER NOT NULL DEFAULT 0,
      deletions INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      PRIMARY KEY (source_id, cik)
    )`);
    db.exec(`INSERT INTO backfill_progress(source_id, cik, pages_done, filings_seen, filings_fetched,
      signals_stored, rejects, deletions, started_at, updated_at, finished_at)
      SELECT 'sec-form4', cik, pages_done, filings_seen, filings_fetched, signals_stored, rejects,
        deletions, started_at, updated_at, finished_at FROM backfill_progress_old`);
    db.exec("DROP TABLE backfill_progress_old");
  });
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

// SQLite cannot add a value to an existing CHECK. Rather than rebuilding `signals` and re-pointing
// the three tables that reference it, rewrite the stored DDL in place and bump the schema version so
// the connection re-reads it. The rows are untouched because nothing about them changes.
function widenSignalsLens(db) {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'signals'").get();
  if (!table?.sql || table.sql.includes("'futures'")) return;
  const ddl = table.sql.replace(
    "CHECK (lens IN ('insiders','disclosures','positioning'))",
    "CHECK (lens IN ('insiders','disclosures','positioning','futures'))"
  );
  if (ddl === table.sql) return;
  const version = db.prepare("PRAGMA schema_version").get().schema_version;
  db.exec("PRAGMA writable_schema = ON");
  try {
    db.prepare("UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = 'signals'").run(ddl);
  } finally {
    db.exec("PRAGMA writable_schema = OFF");
  }
  db.exec(`PRAGMA schema_version = ${version + 1}`);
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
  widenSignalsLens(db);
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
