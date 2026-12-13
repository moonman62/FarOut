import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { isBroadSector, sectorEtfFor } from "../src/config.js";
import { openDb } from "../src/db.js";
import { activeUniverse, getMetaValue, universeForPricing } from "../src/repo.js";
import { parseUniverseFile, refreshUniverse } from "../src/universe.js";
import { createApp } from "../src/server.js";
import { currentKey, loadOrCreateKey } from "../src/auth.js";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const LATER = new Date("2026-12-11T12:00:00.000Z");
const FIXTURE = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const COMMITTED = fileURLToPath(new URL("../data/universe.txt", import.meta.url));
const FIELDS = ["cik", "name", "ticker", "exchange"];

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

function fakeExchange(...rows) {
  return { exchangeFile: async () => ({ fields: FIELDS, data: rows }) };
}

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

function universeRows(db) {
  return db.prepare("SELECT cik, ticker, source, delisted_at FROM universe ORDER BY ticker").all().map((row) => ({ ...row }));
}

function watch(db, ticker) {
  db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?)").run(ticker, null, NOW.toISOString());
}

test("the committed universe is a broad, clean, attributed snapshot", () => {
  const text = readFileSync(COMMITTED, "utf8");
  const parsed = parseUniverseFile(text);
  assert.deepEqual(parsed.errors, []);
  assert.ok(parsed.tickers.length >= 480 && parsed.tickers.length <= 560, `unexpected breadth ${parsed.tickers.length}`);
  assert.equal(new Set(parsed.tickers).size, parsed.tickers.length, "tickers are unique");
  assert.ok(parsed.tickers.includes("AAPL"));
  assert.ok(parsed.tickers.includes("BRK-B"), "class dots normalize to dashes");
  assert.match(text, /Provenance:/);
  assert.match(text, /2026-12-10/);
  assert.match(text, /company_tickers_exchange\.json/);
});

test("the parser folds case, comments, blanks and duplicates and reports bad lines", () => {
  const parsed = parseUniverseFile("# note\n\naapl\nAAPL\nBRK.B\nNOT A TICKER\n# tail\n");
  assert.deepEqual(parsed.tickers, ["AAPL", "BRK-B"]);
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.errors[0].line, 6);
  assert.match(parsed.errors[0].reason, /ticker/i);
});

test("the parser reads a broad sector from TICKER|sector lines and rejects an unknown one", () => {
  const parsed = parseUniverseFile("AAPL|Information technology\nMSFT\nbbb|Energy\n");
  assert.deepEqual(parsed.entries, [
    { ticker: "AAPL", sector: "Information technology" },
    { ticker: "MSFT", sector: null },
    { ticker: "BBB", sector: "Energy" }
  ]);
  assert.deepEqual(parsed.errors, []);

  const bad = parseUniverseFile("AAPL|Semiconductors\nMSFT|Health care\n");
  assert.deepEqual(bad.tickers, ["MSFT"], "a bad sector drops only its own line");
  assert.equal(bad.errors.length, 1);
  assert.equal(bad.errors[0].line, 1);
  assert.match(bad.errors[0].reason, /broad sector/i);
});

test("every committed ticker carries a known broad GICS sector with a mapped ETF", () => {
  const parsed = parseUniverseFile(readFileSync(COMMITTED, "utf8"));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, parsed.tickers.length);
  for (const entry of parsed.entries) {
    assert.ok(isBroadSector(entry.sector), `${entry.ticker} has no broad sector`);
    assert.ok(sectorEtfFor(entry.sector), `${entry.ticker}'s sector has no ETF`);
  }
});

test("a refresh persists the sector onto the resolved universe row", async () => {
  const db = liveDb();
  try {
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-sectors.txt"),
      transport: fakeExchange([1234, "Alpha Corp", "AAA", "Nasdaq"], [4321, "Beta Corp", "BBB", "NYSE"], [777, "Berkshire", "BRK.B", "NYSE"]),
      now: NOW
    });
    const sectors = db.prepare("SELECT ticker, sector FROM universe ORDER BY ticker").all().map((row) => ({ ...row }));
    assert.deepEqual(sectors, [
      { ticker: "AAA", sector: "Information technology" },
      { ticker: "BBB", sector: "Energy" },
      { ticker: "BRK-B", sector: "Financials" }
    ]);
  } finally {
    db.close();
  }
});

test("refresh resolves tickers to padded CIKs and reports unmatched names", async () => {
  const db = liveDb();
  try {
    const report = await refreshUniverse(db, {
      filePath: FIXTURE("universe-small.txt"),
      transport: fakeExchange(
        [1234, "Alpha Corp", "AAA", "Nasdaq"],
        [4321, "Beta Corp", "bbb", "NYSE"],
        [777, "Berkshire Hathaway", "BRK.B", "NYSE"]
      ),
      now: NOW
    });

    assert.equal(report.resolved, 3);
    assert.deepEqual(report.unmatched, [{ ticker: "ZZZZ", source: "committed" }]);
    assert.deepEqual(universeRows(db), [
      { cik: "0000001234", ticker: "AAA", source: "committed", delisted_at: null },
      { cik: "0000004321", ticker: "BBB", source: "committed", delisted_at: null },
      { cik: "0000000777", ticker: "BRK-B", source: "committed", delisted_at: null }
    ]);
    assert.equal(getMetaValue(db, "universe_refreshed_at"), NOW.toISOString());
    assert.equal(report.dry_run, false);
  } finally {
    db.close();
  }
});

test("the watchlist is always folded in and committed membership wins the source", async () => {
  const db = liveDb();
  try {
    watch(db, "WATCH");
    watch(db, "AAA");
    const report = await refreshUniverse(db, {
      filePath: FIXTURE("universe-small.txt"),
      transport: fakeExchange(
        [1234, "Alpha Corp", "AAA", "Nasdaq"],
        [4321, "Beta Corp", "BBB", "NYSE"],
        [777, "Berkshire", "BRK.B", "NYSE"],
        [5555, "Watch Only", "WATCH", "NYSE American"]
      ),
      now: NOW
    });

    assert.equal(report.resolved, 4);
    const rows = Object.fromEntries(universeRows(db).map((r) => [r.ticker, r.source]));
    assert.equal(rows.WATCH, "watchlist");
    assert.equal(rows.AAA, "committed");
  } finally {
    db.close();
  }
});

test("a refresh caches every exchange-file ticker per CIK, including a class sibling", async () => {
  const db = liveDb();
  try {
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-one.txt"),
      transport: fakeExchange(
        [1234, "Alpha Corp", "AAA", "Nasdaq"],
        [777, "Berkshire Hathaway", "BRK.A", "NYSE"],
        [777, "Berkshire Hathaway", "BRK.B", "NYSE"]
      ),
      now: NOW
    });
    const aliases = db.prepare("SELECT symbol, cik FROM ticker_aliases WHERE cik = '0000000777' ORDER BY symbol")
      .all().map((row) => row.symbol);
    assert.deepEqual(aliases, ["BRK-A", "BRK-B", "BRKA", "BRKB"],
      "both the canonical and flattened forms are aliased to the one CIK");
    assert.equal(db.prepare("SELECT cik FROM ticker_aliases WHERE symbol = 'BRKA'").get().cik, "0000000777");
  } finally {
    db.close();
  }
});

test("a dry run leaves the alias table untouched", async () => {
  const db = liveDb();
  try {
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-one.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"], [777, "B", "BRK.B", "NYSE"]),
      now: NOW
    });
    const before = db.prepare("SELECT symbol, cik FROM ticker_aliases ORDER BY symbol").all().map((row) => ({ ...row }));
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-one.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]),
      now: LATER,
      dryRun: true
    });
    assert.deepEqual(db.prepare("SELECT symbol, cik FROM ticker_aliases ORDER BY symbol").all().map((row) => ({ ...row })), before);
  } finally {
    db.close();
  }
});

test("names missing from the exchange file are delisted, and ticker reuse keeps both CIKs", async () => {
  const db = liveDb();
  try {
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-reuse.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"], [111, "Old Xyz", "XYZ", "NYSE"]),
      now: NOW
    });
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-reuse.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"], [222, "New Xyz", "XYZ", "NYSE"]),
      now: LATER
    });

    const xyz = universeRows(db).filter((r) => r.ticker === "XYZ");
    assert.equal(xyz.length, 2, "the old CIK row survives");
    assert.equal(xyz.find((r) => r.cik === "0000000111").delisted_at, LATER.toISOString());
    assert.equal(xyz.find((r) => r.cik === "0000000222").delisted_at, null);

    await refreshUniverse(db, {
      filePath: FIXTURE("universe-one.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]),
      now: LATER
    });
    assert.deepEqual(activeUniverse(db).map((r) => r.ticker), ["AAA"]);
    assert.deepEqual(universeForPricing(db).map((r) => r.ticker), ["AAA"]);
    assert.equal(universeRows(db).filter((r) => r.delisted_at).length, 2);
  } finally {
    db.close();
  }
});

test("a dry run validates and reports without writing", async () => {
  const db = liveDb();
  try {
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-one.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]),
      now: NOW
    });
    const before = universeRows(db);
    const report = await refreshUniverse(db, {
      filePath: FIXTURE("universe-small.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"], [4321, "Beta", "BBB", "NYSE"]),
      now: LATER,
      dryRun: true
    });

    assert.equal(report.dry_run, true);
    assert.equal(report.resolved, 2);
    assert.deepEqual(report.delisted, []);
    assert.deepEqual(universeRows(db), before);
    assert.equal(getMetaValue(db, "universe_refreshed_at"), NOW.toISOString());
  } finally {
    db.close();
  }
});

test("a dry run reports the names a real run would delist", async () => {
  const db = liveDb();
  try {
    await refreshUniverse(db, {
      filePath: FIXTURE("universe-small.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"], [4321, "Beta", "BBB", "NYSE"], [777, "B", "BRK.B", "NYSE"]),
      now: NOW
    });
    const report = await refreshUniverse(db, {
      filePath: FIXTURE("universe-one.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]),
      now: LATER,
      dryRun: true
    });
    assert.deepEqual(report.delisted.map((r) => r.ticker), ["BBB", "BRK-B"]);
    assert.equal(activeUniverse(db).length, 3);
  } finally {
    db.close();
  }
});

test("invalid files and empty exchange snapshots fail without writing or delisting", async () => {
  const db = liveDb();
  try {
    await assert.rejects(
      refreshUniverse(db, { filePath: FIXTURE("universe-invalid.txt"), transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]), now: NOW }),
      /invalid/i
    );
    assert.equal(universeRows(db).length, 0);

    await refreshUniverse(db, {
      filePath: FIXTURE("universe-one.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]),
      now: NOW
    });
    await assert.rejects(
      refreshUniverse(db, { filePath: FIXTURE("universe-small.txt"), transport: fakeExchange(), now: LATER }),
      /empty/i
    );
    assert.equal(activeUniverse(db).length, 1);
    assert.equal(getMetaValue(db, "universe_refreshed_at"), NOW.toISOString());
  } finally {
    db.close();
  }
});

test("a relisted CIK becomes active again", async () => {
  const db = liveDb();
  try {
    await refreshUniverse(db, { filePath: FIXTURE("universe-one.txt"), transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]), now: NOW });
    await refreshUniverse(db, { filePath: FIXTURE("universe-b.txt"), transport: fakeExchange([4321, "Beta", "BBB", "NYSE"]), now: LATER });
    assert.deepEqual(activeUniverse(db).map((r) => r.ticker), ["BBB"]);

    await refreshUniverse(db, { filePath: FIXTURE("universe-one.txt"), transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"]), now: LATER });
    assert.deepEqual(activeUniverse(db).map((r) => r.cik), ["0000001234"]);
  } finally {
    db.close();
  }
});

test("a rerun is idempotent", async () => {
  const db = liveDb();
  try {
    const options = {
      filePath: FIXTURE("universe-small.txt"),
      transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"], [4321, "Beta", "BBB", "NYSE"], [777, "B", "BRK.B", "NYSE"]),
      now: NOW
    };
    await refreshUniverse(db, options);
    const first = universeRows(db);
    const report = await refreshUniverse(db, { ...options, now: LATER });
    assert.equal(report.delisted.length, 0);
    assert.deepEqual(universeRows(db), first);
    assert.equal(getMetaValue(db, "universe_refreshed_at"), LATER.toISOString());
  } finally {
    db.close();
  }
});

test("an older watchlist with an issuer FK is rebuilt and keeps its rows", () => {
  const file = new URL(`../data/test-watch-${randomBytes(4).toString("hex")}.db`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const raw = new DatabaseSync(file);
  raw.exec(`
    CREATE TABLE issuers (ticker TEXT PRIMARY KEY);
    INSERT INTO issuers(ticker) VALUES ('OLD');
    CREATE TABLE watchlist (
      ticker TEXT PRIMARY KEY REFERENCES issuers(ticker) ON DELETE CASCADE,
      note TEXT, created_at TEXT NOT NULL
    );
    INSERT INTO watchlist(ticker, note, created_at) VALUES ('OLD', 'kept', '2026-12-01T00:00:00.000Z');
  `);
  raw.close();
  try {
    const db = openDb(file, { mode: "live" });
    assert.equal(db.prepare("PRAGMA foreign_key_list(watchlist)").all().length, 0);
    assert.equal(db.prepare("SELECT note FROM watchlist WHERE ticker = 'OLD'").get().note, "kept");
    db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES ('NEW', NULL, ?)").run(NOW.toISOString());
    db.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(`${file}${suffix}`)) unlinkSync(`${file}${suffix}`); } catch { /* Windows can hold WAL briefly */ }
    }
  }
});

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

test("the desk reports universe counts and last refresh, and watches unresolved universe names", async () => {
  const db = liveDb();
  watch(db, "WATCH");
  await refreshUniverse(db, {
    filePath: FIXTURE("universe-small.txt"),
    transport: fakeExchange([1234, "Alpha", "AAA", "Nasdaq"], [4321, "Beta", "BBB", "NYSE"], [777, "B", "BRK.B", "NYSE"], [5555, "Watch Only", "WATCH", "NYSE"]),
    now: NOW
  });
  const { server, base } = await serve(db);
  try {
    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.status, 200);
    assert.equal(meta.json.universe.active, 4);
    assert.equal(meta.json.universe.delisted, 0);
    assert.equal(meta.json.universe.last_refresh_at, NOW.toISOString());

    const watched = await call(base, "/api/v1/watchlist");
    assert.ok(watched.json.items.some((i) => i.ticker === "WATCH"), "watch-only names stay visible");

    const add = await call(base, "/api/v1/watchlist", { method: "POST", body: { ticker: "AAA" } });
    assert.equal(add.status, 201);
    const unknown = await call(base, "/api/v1/watchlist", { method: "POST", body: { ticker: "NOPE" } });
    assert.equal(unknown.status, 404);

    const app = await (await fetch(`${base}/app.js`)).text();
    assert.match(app, /universe\.active/);
    assert.match(app, /universe refreshed/);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
