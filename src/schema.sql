PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issuers (
  ticker TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sector TEXT NOT NULL,
  industry TEXT NOT NULL,
  cik TEXT NOT NULL,
  market_cap REAL NOT NULL,
  float_shares REAL NOT NULL,
  -- The last successful SEC shares-outstanding float-proxy fetch; null means never or failed.
  float_fetched_at TEXT,
  avg_volume REAL NOT NULL,
  price REAL NOT NULL,
  price_5d_ago REAL NOT NULL,
  description TEXT NOT NULL,
  tag_json TEXT NOT NULL DEFAULT '[]',
  analyst_coverage INTEGER NOT NULL DEFAULT 0,
  social_heat REAL NOT NULL DEFAULT 0,
  -- A futures contract is a subject but not an issuer: same row shape, its own class. The delivery
  -- month is the immutable half of the key, and the first notice day gates the notice kinds.
  subject_class TEXT NOT NULL DEFAULT 'issuer',
  contract_root TEXT,
  contract_month TEXT,
  contract_first_notice_day TEXT
);

-- Cohort positions per metal root, from the CFTC report. Report-wide figures only: the old/other
-- column groups are the same report split three ways and would triple-count.
CREATE TABLE IF NOT EXISTS cot_observation (
  root TEXT NOT NULL,
  report_date TEXT NOT NULL,
  category TEXT NOT NULL,
  long REAL NOT NULL,
  short REAL NOT NULL,
  oi REAL NOT NULL,
  units TEXT,
  PRIMARY KEY (root, report_date, category)
);

-- Paper interest per metal root. Cover divides registered stock by it, so it belongs to the root and
-- not to a delivery month.
CREATE TABLE IF NOT EXISTS metal_open_interest (
  root TEXT NOT NULL,
  d TEXT NOT NULL,
  oi REAL NOT NULL,
  PRIMARY KEY (root, d)
);

-- The physical series behind a root. The exchange reports stocks per metal, never per month, so this is
-- the correct key for it; a delivery month's notices come from delivery_notice.
CREATE TABLE IF NOT EXISTS metal_registered_stock (
  root TEXT NOT NULL,
  d TEXT NOT NULL,
  registered REAL NOT NULL,
  withdrawn REAL NOT NULL,
  PRIMARY KEY (root, d)
);

-- The retired per-contract series. Dormant: nothing writes it now, and an existing database keeps its
-- rows rather than paying a rename on every open.
CREATE TABLE IF NOT EXISTS registered_stock (
  ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE,
  d TEXT NOT NULL,
  registered REAL NOT NULL,
  withdrawn REAL NOT NULL,
  PRIMARY KEY (ticker, d)
);

CREATE TABLE IF NOT EXISTS delivery_notice (
  ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE,
  d TEXT NOT NULL,
  notices REAL NOT NULL,
  stopped REAL NOT NULL,
  PRIMARY KEY (ticker, d)
);

CREATE TABLE IF NOT EXISTS price_points (
  ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE,
  d TEXT NOT NULL,
  close REAL NOT NULL,
  PRIMARY KEY (ticker, d)
);

CREATE TABLE IF NOT EXISTS actors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('insider','fund','politician','institution')),
  role TEXT NOT NULL,
  org TEXT,
  party TEXT,
  committee TEXT,
  alpha REAL NOT NULL CHECK (alpha BETWEEN 0 AND 1),
  hit_rate REAL NOT NULL CHECK (hit_rate BETWEEN 0 AND 1),
  sample_size INTEGER NOT NULL,
  bio TEXT NOT NULL,
  -- Ticket 05 identity: a filer that did not resolve exactly stays `unresolved` in the queue and
  -- out of AIX. The member fields are the official-list answer once a human promotes the actor.
  status TEXT NOT NULL DEFAULT 'resolved' CHECK (status IN ('resolved','unresolved')),
  chamber TEXT,
  state TEXT,
  district TEXT,
  bioguide_id TEXT,
  queue_reason TEXT,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_id TEXT NOT NULL,
  ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE,
  actor_id TEXT REFERENCES actors(id),
  lens TEXT NOT NULL CHECK (lens IN ('insiders','disclosures','positioning','futures')),
  kind TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('bullish','bearish','neutral')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  strength INTEGER NOT NULL CHECK (strength BETWEEN 1 AND 5),
  informed_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  source_url TEXT NOT NULL,
  -- The declaring source and its trust contract, copied onto every row so scoring reads the row.
  source_id TEXT NOT NULL DEFAULT 'sec-form4',
  provenance_floor REAL,
  reliability_discount REAL,
  eligibility_rule TEXT,
  expected_move REAL,
  lag_kind TEXT,
  excerpt TEXT NOT NULL,
  provenance_quality REAL NOT NULL CHECK (provenance_quality BETWEEN 0 AND 1),
  crowding REAL NOT NULL CHECK (crowding BETWEEN 0 AND 1),
  price_at_disclosure REAL NOT NULL,
  cluster_key TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','priced_in','stale')),
  source TEXT NOT NULL DEFAULT 'demo' CHECK (source IN ('demo','live')),
  as_of TEXT,
  superseded_by TEXT,
  withdrawn_at TEXT,
  row_key TEXT,
  co_owner_json TEXT NOT NULL DEFAULT '[]',
  accession TEXT,
  "table" TEXT,
  row_index INTEGER,
  -- House PTR row evidence: the printed asset, owner relationship, reported band and the committee
  -- placeholder until the congressional scorer lands.
  asset TEXT,
  relationship TEXT,
  committee_fit INTEGER NOT NULL DEFAULT 0 CHECK (committee_fit IN (0,1)),
  amount_low REAL,
  amount_high REAL,
  -- The source descriptor's scoring shape, copied on so scoring reads the row and never a source
  -- id: the strength model, its band ceiling/base/edges and the owner-relationship discount.
  strength_model TEXT,
  band_cap INTEGER,
  band_unknown INTEGER,
  band_tiers_json TEXT,
  relationship_discount REAL,
  half_life_days REAL,
  -- Structural positioning facts: the print's publication and settlement dates, the threshold
  -- multiple and the days-to-cover state. No actor is required for any of them.
  publication_date TEXT NOT NULL DEFAULT '',
  settlement_date TEXT,
  ratio REAL,
  days_to_cover REAL,
  days_to_cover_state TEXT,
  ratio_tiers_json TEXT,
  -- A signal readable before its contract's delivery window: the anticipation, not the event.
  anticipatory INTEGER NOT NULL DEFAULT 0,
  notification_date TEXT,
  document_type TEXT,
  plan_flag INTEGER NOT NULL DEFAULT 0,
  timeliness TEXT,
  raw_path TEXT,
  shares REAL,
  price_usd REAL,
  value_usd REAL,
  price_fallback INTEGER NOT NULL DEFAULT 0,
  -- Bare integers: the runtime migration adds these to older tables without an FK, so a fresh
  -- schema must not enforce one either.
  ingest_run_id INTEGER,
  raw_pruned_at TEXT,
  calibration INTEGER NOT NULL DEFAULT 0 CHECK (calibration IN (0,1)),
  calibration_run INTEGER,
  actor_role TEXT
);

CREATE INDEX IF NOT EXISTS idx_signals_ticker ON signals(ticker, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_lens ON signals(lens, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_actor ON signals(actor_id);

CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  source_url TEXT,
  confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_ticker ON notes(ticker, created_at DESC);

-- No issuer FK: live mode can watch a resolved universe name before its first filing
-- creates an issuer row. Demo rows still reference seeded issuers in practice.
CREATE TABLE IF NOT EXISTS watchlist (
  ticker TEXT PRIMARY KEY,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE,
  signal_id INTEGER REFERENCES signals(id) ON DELETE SET NULL,
  level TEXT NOT NULL CHECK (level IN ('critical','high','watch','ambient')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT,
  day TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  source_url TEXT,
  amends_accession TEXT,
  run_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_alerts_unread ON alerts(read_at, created_at DESC);
-- The one-alert-per-(ticker, day) guard lives in db.js, after an older table has gained `day`.

-- Live ingest health. One row per run; never rewritten after it finishes.
CREATE TABLE IF NOT EXISTS ingest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','partial','failed','skipped')),
  trigger TEXT NOT NULL DEFAULT 'schedule',
  dry_run INTEGER NOT NULL DEFAULT 0 CHECK (dry_run IN (0,1)),
  issuers_polled INTEGER NOT NULL DEFAULT 0,
  filings_fetched INTEGER NOT NULL DEFAULT 0,
  signals_stored INTEGER NOT NULL DEFAULT 0,
  rejects INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  stages_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_ingest_runs_started ON ingest_runs(started_at DESC);

-- One cursor per source and subject. `subject` is stored in `cik`: a reporting CIK for EDGAR, and
-- any stable source key elsewhere, so a source without a CIK still has a cursor of its own.
CREATE TABLE IF NOT EXISTS ingest_cursors (
  source_id TEXT NOT NULL DEFAULT 'sec-form4',
  cik TEXT NOT NULL,
  last_accession TEXT,
  last_acceptance_at TEXT,
  updated_at TEXT NOT NULL,
  tolerated_deletion_at TEXT,
  PRIMARY KEY (source_id, cik)
);

-- One stored document per source and accession. `cik` is nullable because a source need not have
-- one; the source's own cursor `subject` (a CIK, a year, a ticker) is stored instead so retry and
-- deletion stay source-agnostic.
CREATE TABLE IF NOT EXISTS filings_inbox (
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
  -- How many times an OCR pass has tried this scan; two failures is a document to read by hand.
  ocr_attempts INTEGER NOT NULL DEFAULT 0,
  -- The mean confidence of the OCR that read this scan; null means a text layer.
  ocr_confidence REAL,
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
);
CREATE INDEX IF NOT EXISTS idx_inbox_state ON filings_inbox(state, fetched_at DESC);

-- The current House membership universe, from the official MemberData.xml. Discovery needs it to
-- keep an index row only for someone who is actually a member; identity resolution and committees
-- are later tickets. `state_district` is the Clerk's `CA11` form, `00` at large.
CREATE TABLE IF NOT EXISTS members (
  bioguide_id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  name TEXT NOT NULL,
  suffix TEXT,
  state TEXT NOT NULL,
  district TEXT NOT NULL,
  state_district TEXT NOT NULL,
  chamber TEXT NOT NULL DEFAULT 'House',
  party TEXT,
  -- The official committee assignments as parsed JSON, kept beside the normalized table below.
  committees TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_state_district ON members(last_name, state_district);

-- Official committee names, from the list's parallel `<committees>` block.
CREATE TABLE IF NOT EXISTS committees (
  comcode TEXT PRIMARY KEY,
  name TEXT,
  updated_at TEXT NOT NULL
);

-- One official assignment per member and committee. A refresh replaces both tables together.
CREATE TABLE IF NOT EXISTS member_committees (
  bioguide_id TEXT NOT NULL REFERENCES members(bioguide_id) ON DELETE CASCADE,
  comcode TEXT NOT NULL,
  rank INTEGER,
  subcommittee_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (bioguide_id, comcode)
);
CREATE INDEX IF NOT EXISTS idx_member_committees_comcode ON member_committees(comcode);

-- A filer the official list could not resolve exactly. The row is the inbox's review queue: it
-- names the source document, the printed filer and, for an ambiguity, every official candidate.
CREATE TABLE IF NOT EXISTS identity_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  accession TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('unmatched','ambiguous','missing_filer')),
  identity_key TEXT,
  filer_json TEXT NOT NULL DEFAULT '{}',
  candidates_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','resolved')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_bioguide_id TEXT,
  UNIQUE (source_id, accession)
);
CREATE INDEX IF NOT EXISTS idx_identity_queue_state ON identity_queue(state, created_at DESC);

-- A manual resolution survives later evidence: the filer's stable key now maps to the member actor,
-- so a rerun of a still-unmatched index row resolves instead of opening a fresh placeholder.
CREATE TABLE IF NOT EXISTS identity_aliases (
  identity_key TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  bioguide_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS price_bars (
  ticker TEXT NOT NULL,
  d TEXT NOT NULL,
  open REAL,
  high REAL,
  low REAL,
  close REAL NOT NULL,
  adjclose REAL,
  volume INTEGER,
  events_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'yahoo',
  retrieved_at TEXT NOT NULL,
  PRIMARY KEY (ticker, d)
);

-- A trading day with no usable close. Kept separate from price_bars so the outage is
-- visible and never filled with the previous close.
CREATE TABLE IF NOT EXISTS price_unpriced_days (
  ticker TEXT NOT NULL,
  d TEXT NOT NULL,
  reason TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (ticker, d)
);

-- Historical windows already requested from the price provider. A backfill resume reuses a
-- covered window instead of spending the provider's rate again; a failed window is not recorded.
CREATE TABLE IF NOT EXISTS price_history_ranges (
  ticker TEXT NOT NULL,
  from_d TEXT NOT NULL,
  to_d TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  PRIMARY KEY (ticker, from_d, to_d)
);

-- One OCC report per symbol and session, stored before any classification. Volume is summed over
-- account types and exchanges; the contract list carries the per-series open interest a later skew
-- read needs. Spot is the report session's cached close and stays null when no bar exists.
CREATE TABLE IF NOT EXISTS occ_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  report_date TEXT NOT NULL,
  publication_date TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL,
  call_volume INTEGER NOT NULL DEFAULT 0,
  put_volume INTEGER NOT NULL DEFAULT 0,
  call_volume_accounts_json TEXT,
  put_volume_accounts_json TEXT,
  series_count INTEGER NOT NULL DEFAULT 0,
  call_open_interest INTEGER NOT NULL DEFAULT 0,
  put_open_interest INTEGER NOT NULL DEFAULT 0,
  series_json TEXT NOT NULL DEFAULT '[]',
  spot REAL,
  spot_source TEXT,
  raw_path TEXT,
  raw_sha256 TEXT,
  source_id TEXT NOT NULL DEFAULT 'occ-options',
  ingest_run_id INTEGER,
  calibration INTEGER NOT NULL DEFAULT 0 CHECK (calibration IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE (symbol, report_date)
);

CREATE INDEX IF NOT EXISTS idx_occ_observations_report ON occ_observations(report_date DESC);

CREATE TABLE IF NOT EXISTS daily_ranks (
  d TEXT NOT NULL,
  ticker TEXT NOT NULL,
  aix INTEGER NOT NULL,
  tier TEXT NOT NULL,
  direction TEXT NOT NULL,
  components_json TEXT NOT NULL,
  rank INTEGER NOT NULL,
  methodology_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (d, ticker)
);

CREATE TABLE IF NOT EXISTS cohorts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signal_id INTEGER REFERENCES signals(id) ON DELETE SET NULL,
  row_key TEXT NOT NULL,
  ticker TEXT NOT NULL,
  direction TEXT NOT NULL,
  kind TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  entry_date TEXT,
  entry_close REAL,
  horizon_days INTEGER NOT NULL,
  exit_date TEXT,
  exit_close REAL,
  benchmark_symbol TEXT,
  benchmark_entry REAL,
  benchmark_exit REAL,
  issuer_return REAL,
  benchmark_return REAL,
  excess_return REAL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed','unpriced')),
  unpriced_reason TEXT,
  created_at TEXT NOT NULL,
  accession TEXT,
  aix INTEGER,
  cost_rate REAL NOT NULL DEFAULT 0.0015,
  rules_version TEXT,
  sector_symbol TEXT,
  sector_entry_close REAL,
  sector_exit_close REAL,
  sector_return REAL,
  sector_excess_return REAL,
  superseded_at TEXT,
  superseded_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_cohorts_state ON cohorts(state, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_cohorts_signal ON cohorts(signal_id);

CREATE TABLE IF NOT EXISTS paper_books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  d TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long','short')),
  rules_version TEXT NOT NULL,
  notional REAL NOT NULL DEFAULT 100000,
  created_at TEXT NOT NULL,
  UNIQUE (d, side)
);

CREATE TABLE IF NOT EXISTS paper_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES paper_books(id) ON DELETE CASCADE,
  ticker TEXT NOT NULL,
  rank INTEGER NOT NULL,
  aix INTEGER NOT NULL,
  direction TEXT NOT NULL,
  signal_id INTEGER REFERENCES signals(id) ON DELETE SET NULL,
  entry_date TEXT,
  entry_close REAL,
  horizon_days INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed','unpriced')),
  unpriced_reason TEXT,
  created_at TEXT NOT NULL,
  accession TEXT,
  exit_date TEXT,
  exit_close REAL,
  benchmark_symbol TEXT,
  benchmark_entry REAL,
  benchmark_exit REAL,
  issuer_return REAL,
  benchmark_return REAL,
  excess_return REAL,
  cost_rate REAL NOT NULL DEFAULT 0.0015,
  rules_version TEXT,
  sector_symbol TEXT,
  sector_entry_close REAL,
  sector_exit_close REAL,
  sector_return REAL,
  sector_excess_return REAL,
  superseded_at TEXT,
  superseded_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_positions_book ON paper_positions(book_id, rank);
CREATE INDEX IF NOT EXISTS idx_positions_state ON paper_positions(state, entry_date);

CREATE TABLE IF NOT EXISTS outcomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cohort_id INTEGER REFERENCES cohorts(id) ON DELETE SET NULL,
  position_id INTEGER REFERENCES paper_positions(id) ON DELETE SET NULL,
  horizon_days INTEGER NOT NULL,
  measured_at TEXT NOT NULL,
  issuer_return REAL,
  benchmark_return REAL,
  excess_return REAL,
  hit INTEGER CHECK (hit IN (0,1)),
  benchmark_symbol TEXT,
  sector_symbol TEXT,
  sector_return REAL,
  sector_excess_return REAL,
  rules_version TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_cohort ON outcomes(cohort_id, horizon_days) WHERE cohort_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_position ON outcomes(position_id, horizon_days) WHERE position_id IS NOT NULL;

-- One row per day the ledger materialised a snapshot. Append-only: a later rebuild of the same day
-- reads the stored ranks instead of scoring again.
CREATE TABLE IF NOT EXISTS ledger_days (
  d TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  rules_version TEXT NOT NULL,
  ranked_count INTEGER NOT NULL DEFAULT 0,
  long_candidates INTEGER NOT NULL DEFAULT 0,
  short_candidates INTEGER NOT NULL DEFAULT 0,
  priced_count INTEGER NOT NULL DEFAULT 0,
  unpriced_count INTEGER NOT NULL DEFAULT 0,
  benchmark_priced INTEGER NOT NULL DEFAULT 0,
  note TEXT
);

-- Append-only ledger event log. A correction (a superseded or withdrawn source filing) is a new
-- row here; the cohort or pick it touches keeps its original entry and fills.
CREATE TABLE IF NOT EXISTS ledger_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  cohort_id INTEGER REFERENCES cohorts(id) ON DELETE SET NULL,
  position_id INTEGER REFERENCES paper_positions(id) ON DELETE SET NULL,
  accession TEXT,
  superseded_by TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_ledger_events_cohort ON ledger_events(cohort_id);
CREATE INDEX IF NOT EXISTS idx_ledger_events_position ON ledger_events(position_id);

CREATE TABLE IF NOT EXISTS universe (
  cik TEXT PRIMARY KEY,
  ticker TEXT NOT NULL,
  name TEXT,
  exchange TEXT,
  sector TEXT,
  source TEXT NOT NULL DEFAULT 'committed',
  added_at TEXT NOT NULL,
  refreshed_at TEXT NOT NULL,
  delisted_at TEXT
);

-- Every ticker the SEC exchange file names for a CIK, in canonical and flattened form. FINRA
-- flattens class shares (`BRKA`), so a universe with only `BRK.B` still resolves the sibling class
-- to the same issuer. This is the exchange file's own evidence, replaced whole at each refresh.
CREATE TABLE IF NOT EXISTS ticker_aliases (
  symbol TEXT PRIMARY KEY,
  cik TEXT NOT NULL,
  ticker TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticker_aliases_cik ON ticker_aliases(cik);

CREATE TABLE IF NOT EXISTS actor_roles (
  actor_cik TEXT NOT NULL,
  issuer_cik TEXT NOT NULL,
  role TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (actor_cik, issuer_cik, role)
);

-- A calibration backfill keeps its own progress so the nightly cursor keeps its seven-day window.
-- One row per issuer; `pages_done` is the resume point and `finished_at` skips a completed name.
CREATE TABLE IF NOT EXISTS backfill_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','partial','failed','skipped')),
  dry_run INTEGER NOT NULL DEFAULT 0 CHECK (dry_run IN (0,1)),
  trigger TEXT NOT NULL DEFAULT 'manual',
  window_from TEXT NOT NULL,
  window_to TEXT NOT NULL,
  issuers_total INTEGER NOT NULL DEFAULT 0,
  issuers_done INTEGER NOT NULL DEFAULT 0,
  filings_seen INTEGER NOT NULL DEFAULT 0,
  filings_fetched INTEGER NOT NULL DEFAULT 0,
  signals_stored INTEGER NOT NULL DEFAULT 0,
  rejects INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  priced INTEGER NOT NULL DEFAULT 0,
  unpriced INTEGER NOT NULL DEFAULT 0,
  evaluated INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_backfill_runs_started ON backfill_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS backfill_progress (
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
);

-- Per-role empirical evidence from backfilled signals, inspectable before go-live. This is not a
-- ledger: no cohort or pick row is written, so the forward record starts empty at go-live.
CREATE TABLE IF NOT EXISTS calibration_evidence (
  role TEXT NOT NULL,
  horizon_days INTEGER NOT NULL,
  n INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  run_id INTEGER,
  PRIMARY KEY (role, horizon_days)
);
