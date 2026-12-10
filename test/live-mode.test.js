import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { modeFromEnv, dbPathFor } from "../src/config.js";
import { openDb } from "../src/db.js";
import { ingestSignal, setMetaValue } from "../src/repo.js";
import { seed } from "../scripts/seed.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function call(base, path, { method = "GET", body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "X-API-Key": currentKey(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json };
}

async function stop(server, db) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
}

test("source mode defaults to demo, accepts live explicitly, and rejects typos", () => {
  assert.equal(modeFromEnv(undefined), "demo");
  assert.equal(modeFromEnv(""), "demo");
  assert.equal(modeFromEnv("demo"), "demo");
  assert.equal(modeFromEnv("live"), "live");
  assert.equal(modeFromEnv(" LIVE "), "live");
  assert.throws(() => modeFromEnv("production"), /FAROUT_MODE/);
});

test("each mode has its own database and an explicit path wins", () => {
  assert.match(dbPathFor("demo", ""), /farout\.db$/);
  assert.match(dbPathFor("live", ""), /live\.db$/);
  assert.notEqual(dbPathFor("demo", ""), dbPathFor("live", ""));
  assert.equal(dbPathFor("live", "/tmp/custom.db"), "/tmp/custom.db");
});

test("a fresh live database reports live metadata through the API", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const boot = await call(base, "/api/bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(boot.json.demo, false);
    assert.equal(boot.json.source, "live");
    assert.equal(boot.json.as_of, null);

    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.status, 200);
    assert.equal(meta.json.demo, false);
    assert.equal(meta.json.source, "live");
    assert.equal(meta.json.as_of, null);
    assert.equal(meta.json.methodology_version, "aix-2");
  } finally {
    await stop(server, db);
  }
});

const NOW = new Date("2026-12-10T00:00:00Z");
const AS_OF = "2026-12-10T12:00:00.000Z";

async function demoServer() {
  const db = openDb(":memory:");
  seed(db, { now: NOW });
  setMetaValue(db, "as_of", AS_OF);
  const { server, base } = await serve(db);
  return { db, server, base };
}

function addLiveFixture(db) {
  db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,price,price_5d_ago,description)
    VALUES('LIVE','Live Co','Software','Testing','999999',1e9,1e7,1e6,10,10,'live fixture')`).run();
  db.prepare(`INSERT INTO actors(id,name,kind,role,org,alpha,hit_rate,sample_size,bio)
    VALUES('live-insider','Live Insider','insider','CEO','Live Co',0.6,0.5,0,'fixture')`).run();
  ingestSignal(db, {
    external_id: "live-1", ticker: "LIVE", actor_id: "live-insider", lens: "insiders",
    kind: "open_market_buy", direction: "bullish", title: "Live purchase", detail: "detail",
    strength: 3, informed_at: "2026-12-08", observed_at: "2026-12-09", source_kind: "sec_form4",
    source_ref: "Form 4 — accession A-1", source_url: "https://www.sec.gov/A-1", excerpt: "x",
    provenance_quality: 1, crowding: 0.2, price_at_disclosure: 10, cluster_key: null,
    source: "live", as_of: AS_OF, row_key: "A-1|non_derivative|0", co_owner_json: "[]",
    accession: "A-1", table: "non_derivative", row_index: 0, document_type: "4",
    plan_flag: 0, timeliness: null, raw_path: null
  });
}

test("demo mode labels rows and every payload from DB metadata", async () => {
  const { db, server, base } = await demoServer();
  try {
    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.status, 200);
    assert.equal(meta.json.demo, true);
    assert.equal(meta.json.source, "demo");
    assert.equal(meta.json.as_of, AS_OF);
    assert.equal(meta.json.methodology_version, "aix-1");

    const opps = await call(base, "/api/v1/opportunities?limit=1");
    const ticker = opps.json.items[0].ticker;
    const actors = await call(base, "/api/v1/actors?limit=1");
    const actorId = actors.json.items[0].id;
    const signals = await call(base, "/api/v1/signals?limit=1");
    const signalId = signals.json.items[0].id;
    assert.equal(signals.json.items[0].source, "demo");
    assert.equal(signals.json.items[0].as_of, NOW.toISOString());

    const paths = [
      "/api/bootstrap", "/api/v1/meta", "/api/v1/opportunities?limit=1", "/api/v1/issuers?limit=1",
      `/api/v1/issuers/${ticker}`, `/api/v1/issuers/${ticker}/brief`, "/api/v1/signals?limit=1",
      `/api/v1/signals/${signalId}`, "/api/v1/actors?limit=1", `/api/v1/actors/${actorId}`,
      "/api/v1/watchlist", "/api/v1/alerts?limit=1", `/api/v1/issuers/${ticker}/notes`
    ];
    for (const path of paths) {
      const res = await call(base, path);
      assert.equal(res.status, 200, path);
      assert.equal(res.json.source, "demo", `${path} source`);
      assert.equal(res.json.demo, true, `${path} demo`);
      assert.equal(res.json.as_of, path === `/api/v1/signals/${signalId}` ? NOW.toISOString() : AS_OF, `${path} as_of`);
    }

    const watch = await call(base, "/api/v1/watchlist", { method: "POST", body: { ticker } });
    assert.equal(watch.json.source, "demo");
    const note = await call(base, "/api/v1/notes", { method: "POST", body: { ticker, body: "checked" } });
    assert.equal(note.json.source, "demo");
    const read = await call(base, "/api/v1/alerts/read", { method: "POST", body: { all: true } });
    assert.equal(read.json.source, "demo");

    const dossier = await call(base, `/api/v1/issuers/${ticker}`);
    assert.equal(dossier.json.source, "demo");
    assert.equal(dossier.json.signals[0].source, "demo");
  } finally {
    await stop(server, db);
  }
});

test("live rows are labelled live while demo rows stay demo", async () => {
  const db = openDb(":memory:", { mode: "live" });
  addLiveFixture(db);
  const { server, base } = await serve(db);
  try {
    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.json.source, "live");
    assert.equal(meta.json.as_of, null);
    assert.equal(meta.json.counts.signals, 1);

    const signals = await call(base, "/api/v1/signals");
    assert.equal(signals.json.source, "live");
    assert.equal(signals.json.items[0].source, "live");
    assert.equal(signals.json.items[0].as_of, AS_OF);

    const dossier = await call(base, `/api/v1/issuers/LIVE`);
    assert.equal(dossier.json.source, "live");
    assert.equal(dossier.json.signals[0].source, "live");
  } finally {
    await stop(server, db);
  }
});

const SIGNAL_ADDITIONS = [
  "source", "as_of", "superseded_by", "row_key", "co_owner_json", "accession",
  "table", "row_index", "document_type", "plan_flag", "timeliness", "raw_path"
];
const LIVE_TABLES = [
  "ingest_runs", "ingest_cursors", "filings_inbox", "price_bars", "daily_ranks",
  "cohorts", "paper_books", "paper_positions", "outcomes", "universe", "actor_roles"
];

function signalColumns(db) {
  return db.prepare("PRAGMA table_info(signals)").all().map((r) => r.name);
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
}

test("both modes carry the live schema additions without touching fixture columns", () => {
  for (const mode of ["demo", "live"]) {
    const db = openDb(":memory:", { mode });
    const columns = signalColumns(db);
    for (const column of SIGNAL_ADDITIONS) assert.ok(columns.includes(column), `${mode}: ${column}`);
    const tables = tableNames(db);
    for (const table of LIVE_TABLES) assert.ok(tables.includes(table), `${mode}: ${table}`);
    assert.ok(columns.includes("external_id"), `${mode}: fixture signals intact`);
    db.close();
  }
});

test("an existing v0.1 database is migrated in place", () => {
  const file = new URL(`../data/test-old-${randomBytes(4).toString("hex")}.db`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const raw = new DatabaseSync(file);
  raw.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      external_id TEXT NOT NULL UNIQUE,
      ticker TEXT NOT NULL,
      actor_id TEXT,
      lens TEXT NOT NULL,
      kind TEXT NOT NULL,
      direction TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      strength INTEGER NOT NULL,
      informed_at TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      source_ref TEXT NOT NULL,
      source_url TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      provenance_quality REAL NOT NULL,
      crowding REAL NOT NULL,
      price_at_disclosure REAL NOT NULL,
      cluster_key TEXT,
      status TEXT NOT NULL DEFAULT 'open'
    );
    INSERT INTO meta(key, value) VALUES ('demo', 'true'), ('source', 'demo');
    INSERT INTO signals(external_id, ticker, lens, kind, direction, title, detail, strength,
      informed_at, observed_at, source_kind, source_ref, source_url, excerpt, provenance_quality,
      crowding, price_at_disclosure)
      VALUES ('old-1', 'OLD', 'insiders', 'open_market_buy', 'bullish', 'Old', 'Old',
      3, '2026-12-01', '2026-12-02', 'sec_form4', 'ref', 'https://www.sec.gov/x', 'x', 1, 0.2, 10);
  `);
  raw.close();

  try {
    const db = openDb(file);
    const columns = signalColumns(db);
    for (const column of SIGNAL_ADDITIONS) assert.ok(columns.includes(column), column);
    const migrated = db.prepare("SELECT source, as_of FROM signals WHERE external_id = 'old-1'").get();
    assert.equal(migrated.source, "demo");
    assert.equal(migrated.as_of, null);
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'source'").get().value, "demo");
    db.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(`${file}${suffix}`)) unlinkSync(`${file}${suffix}`); } catch { /* Windows can hold WAL briefly */ }
    }
  }
});

test("an empty live desk answers empty reads and explains ingest", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.status, 200);
    assert.equal(meta.json.empty, true);
    assert.equal(meta.json.counts.issuers, 0);
    assert.equal(meta.json.counts.signals, 0);
    assert.match(meta.json.ingest_hint, /pnpm ingest/);

    for (const path of ["/api/v1/opportunities", "/api/v1/issuers", "/api/v1/signals", "/api/v1/actors", "/api/v1/watchlist"]) {
      const res = await call(base, path);
      assert.equal(res.status, 200, path);
      assert.equal(res.json.source, "live", path);
    }
    const opportunities = await call(base, "/api/v1/opportunities");
    assert.equal(opportunities.json.total, 0);
    assert.deepEqual(opportunities.json.items, []);

    db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,price,price_5d_ago,description)
      VALUES('EMPTY','Empty Co','Software','Testing','999998',1e9,1e7,1e6,10,10,'no signals')`).run();
    const stillEmpty = await call(base, "/api/v1/meta");
    assert.equal(stillEmpty.json.counts.issuers, 1);
    assert.equal(stillEmpty.json.empty, true, "an issuer without filings is still an empty desk");
  } finally {
    await stop(server, db);
  }
});

test("demo and live databases never mix rows", () => {
  const demo = openDb(":memory:");
  seed(demo, { now: NOW });
  const live = openDb(":memory:", { mode: "live" });

  assert.ok(demo.prepare("SELECT COUNT(*) n FROM signals").get().n > 0);
  assert.equal(live.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  assert.equal(demo.prepare("SELECT COUNT(*) n FROM signals WHERE source = 'live'").get().n, 0);

  addLiveFixture(live);
  assert.equal(live.prepare("SELECT COUNT(*) n FROM signals WHERE source = 'demo'").get().n, 0);
  assert.equal(demo.prepare("SELECT COUNT(*) n FROM signals WHERE source = 'live'").get().n, 0);

  demo.close();
  live.close();
});

test("FAROUT_MODE=live boots a fresh live database instead of refusing", async () => {
  const tag = randomBytes(4).toString("hex");
  const dbFile = new URL(`../data/test-live-${tag}.db`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const keyFile = new URL(`../data/test-live-key-${tag}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const env = { ...process.env, FAROUT_MODE: "live", FAROUT_DB: dbFile, FAROUT_KEY: keyFile, FAROUT_PORT: "0" };
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server.js"], {
    cwd: root, env, stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });

  try {
    const url = await waitFor(() => output.match(/listening on (http:\/\/\S+)/)?.[1], () => output);
    const meta = await fetch(`${url}/api/v1/meta`, { headers: { "X-API-Key": readKey(keyFile) } });
    assert.equal(meta.status, 200);
    const body = await meta.json();
    assert.equal(body.source, "live");
    assert.equal(body.demo, false);
    assert.equal(body.counts.issuers, 0);
    assert.equal(body.empty, true);
  } finally {
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(`${dbFile}${suffix}`)) unlinkSync(`${dbFile}${suffix}`); } catch { /* brief windows lock */ }
    }
    try { if (existsSync(keyFile)) unlinkSync(keyFile); } catch { /* best effort */ }
  }
});

test("the ingest entry prepares the live database without fetching", () => {
  const tag = randomBytes(4).toString("hex");
  const dbFile = new URL(`../data/test-ingest-${tag}.db`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const contact = fileURLToPath(new URL("./fixtures/contact.txt", import.meta.url));
  try {
    const out = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "src/ingest.js"], {
      cwd: root,
      env: { ...process.env, FAROUT_MODE: "live", FAROUT_DB: dbFile, FAROUT_CONTACT_FILE: contact },
      encoding: "utf8"
    });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /foundation ready/);

    const db = openDb(dbFile, { mode: "live" });
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'source'").get().value, "live");
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'demo'").get().value, "false");
    db.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(`${dbFile}${suffix}`)) unlinkSync(`${dbFile}${suffix}`); } catch { /* brief windows lock */ }
    }
  }
});

test("the SPA ships a live banner and an ingest empty state", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const app = await (await fetch(`${base}/app.js`)).text();
    assert.match(app, /live-banner/);
    assert.match(app, /awaiting first ingest/);
    assert.match(app, /dataset\.mode/);
    assert.match(app, /ingest-health/);
    assert.match(app, /refreshIngestHealth/);
    const ui = await (await fetch(`${base}/ui.js`)).text();
    assert.match(ui, /liveEmpty/);
    const css = await (await fetch(`${base}/styles.css`)).text();
    assert.match(css, /\.live-banner/);
    assert.match(css, /\.ingest-health\[data-health="failed"\]/);
    for (const path of ["/llms.txt", "/openapi.json"]) {
      assert.equal((await fetch(`${base}${path}`)).status, 200, path);
    }
    const llms = await (await fetch(`${base}/llms.txt`)).text();
    assert.match(llms, /FAROUT_MODE=live/);
  } finally {
    await stop(server, db);
  }
});

async function waitFor(read, diagnostics = () => "", timeout = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out; output: ${diagnostics()}`);
}

const readKey = (path) => readFileSync(path, "utf8").trim();

