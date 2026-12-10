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
  avg_volume REAL NOT NULL,
  price REAL NOT NULL,
  price_5d_ago REAL NOT NULL,
  description TEXT NOT NULL,
  tag_json TEXT NOT NULL DEFAULT '[]',
  analyst_coverage INTEGER NOT NULL DEFAULT 0,
  social_heat REAL NOT NULL DEFAULT 0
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
  bio TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_id TEXT NOT NULL UNIQUE,
  ticker TEXT NOT NULL REFERENCES issuers(ticker) ON DELETE CASCADE,
  actor_id TEXT REFERENCES actors(id),
  lens TEXT NOT NULL CHECK (lens IN ('insiders','disclosures','positioning')),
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
  excerpt TEXT NOT NULL,
  provenance_quality REAL NOT NULL CHECK (provenance_quality BETWEEN 0 AND 1),
  crowding REAL NOT NULL CHECK (crowding BETWEEN 0 AND 1),
  price_at_disclosure REAL NOT NULL,
  cluster_key TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','priced_in','stale'))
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

CREATE TABLE IF NOT EXISTS watchlist (
  ticker TEXT PRIMARY KEY REFERENCES issuers(ticker) ON DELETE CASCADE,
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
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_unread ON alerts(read_at, created_at DESC);
