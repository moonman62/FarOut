// The ledger through the job seam. Signals are stored as the parser would store them, prices come
// from a fake transport, and each assertion is about observable ledger state: snapshot order, next
// close, exact horizons, unpriced exclusion, append-only corrections and benchmark legs.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { runLedgerDay, ledgerMetrics } from "../src/ledger-run.js";
import { form4Source } from "../src/sources/form4.js";
import { createApp } from "../src/server.js";
import { currentKey, loadOrCreateKey } from "../src/auth.js";
import { addTradingDays, nextTradingDay } from "../src/market-calendar.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

const DAY = "2026-12-10";
const at = (day, hour = 22) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00.000Z`);
const NOW = at(DAY);

/** Every weekday from `from` to `to`, holiday-free enough for the fixtures used here. */
function sessions(from, to) {
  const out = [];
  for (let d = from; d <= to;) {
    out.push(d);
    d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  return out;
}

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

function addIssuer(db, ticker, { sector = "Software", cik = null } = {}) {
  const stamp = NOW.toISOString();
  db.prepare(`INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares,
    avg_volume, price, price_5d_ago, description) VALUES(?,?,?,?,?,0,0,0,0,0,'')`)
    .run(ticker, `${ticker} Inc`, sector, "Test", cik ?? `00000000${ticker.length}${ticker}`);
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(cik ?? `00000000${ticker.length}${ticker}`, ticker, `${ticker} Inc`, stamp, stamp);
}

/** Insert a live signal exactly as the store would: priced, current and sourced. */
function addSignal(db, {
  ticker, direction = "bullish", accession = `acc-${ticker}`, observed = DAY,
  shares = 10_000, price = 100, value = shares * price, calibration = false
}) {
  const informed = new Date(Date.parse(`${observed}T14:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const kind = direction === "bearish" ? "open_market_sell" : "open_market_buy";
  db.prepare(`INSERT INTO signals(external_id, ticker, lens, kind, direction, title, detail, strength,
    informed_at, observed_at, source_kind, source_ref, source_url, excerpt, provenance_quality,
    crowding, price_at_disclosure, status, source, as_of, row_key, accession, "table", row_index,
    document_type, shares, price_usd, value_usd, price_fallback, calibration)
    VALUES(?,?,'insiders',?,?,?,?,1,?,?,'sec_form4','ref','https://example.test/x','x',1,0.1,?,'open','live',?,?,?,'non_derivative',0,'4',?,?,?,0,?)`)
    .run(`insider:${accession}`, ticker, kind, direction, `${ticker} ${kind}`, "fixture",
      informed, observed, price, NOW.toISOString(), `${accession}|non_derivative|0`, accession,
      shares, price, value, calibration ? 1 : 0);
}

/** A fake Yahoo transport returning a full one-year file per known ticker. */
function fakePrices(series) {
  const calls = [];
  return {
    calls,
    async getDailyBars(ticker) {
      calls.push(ticker);
      const rows = series[ticker];
      if (!rows) return { ok: false, reason: "not_found" };
      return { ok: true, bars: rows.map((close, i) => ({ d: sessions("2026-12-10", "2027-02-01")[i], close, adjclose: close, volume: 1000 })), events: [] };
    }
  };
}

function seriesFor(map, until = "2027-02-01") {
  const days = sessions("2026-12-10", "2027-02-01").filter((day) => day <= until);
  return Object.fromEntries(Object.entries(map).map(([ticker, closes]) => [
    ticker, days.map((_, i) => closes[Math.min(i, closes.length - 1)])
  ]));
}

function fakeSec() {
  return {
    calls: [],
    async submissions() {
      return { filings: { recent: { accessionNumber: [], form: [], acceptanceDateTime: [], filingDate: [], primaryDocument: [] } } };
    },
    async fetchAccession() {}
  };
}

const base = (prices, now) => ({ transport: fakeSec(), sources: [form4Source], prices, now, rawDir: null });

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test("the day is snapshotted before any pick is created, and entries fill at the next close", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA");
    addIssuer(db, "BBB", { sector: "Oil & gas" });
    addSignal(db, { ticker: "AAA" });
    addSignal(db, { ticker: "BBB", direction: "bearish", price: 200, value: 2_000_000 });
    const prices = fakePrices(seriesFor({ AAA: [100], BBB: [200], SPY: [100], XLK: [100], XLE: [100] }));

    await runDaily(db, base(prices, NOW));
    const ledgerDay = db.prepare("SELECT * FROM ledger_days WHERE d = ?").get(DAY);
    assert.ok(ledgerDay, "the snapshot is materialised on the day");
    assert.equal(ledgerDay.ranked_count, 2);

    const books = db.prepare("SELECT * FROM paper_books ORDER BY side").all();
    assert.deepEqual(books.map((book) => book.side), ["long", "short"]);
    assert.equal(books[0].notional, 100_000);

    const positions = db.prepare("SELECT * FROM paper_positions ORDER BY book_id, horizon_days").all();
    assert.equal(positions.length, 4, "two names, each horizon");
    for (const position of positions) {
      assert.equal(position.entry_date, nextTradingDay(DAY));
      assert.equal(position.entry_close, null, "a pick is never filled on its own snapshot day");
    }

    const later = at("2026-12-11");
    await runDaily(db, base(prices, later));
    const filled = db.prepare("SELECT * FROM paper_positions WHERE entry_date = ? ORDER BY id").all(nextTradingDay(DAY));
    assert.equal(filled.length, 4);
    for (const position of filled) {
      assert.equal(position.state, "open");
      assert.equal(position.entry_close, position.ticker === "AAA" ? 100 : 200);
    }
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ledger_days").get().n, 2);
  } finally {
    db.close();
  }
});

test("a missing entry close marks the pick and cohort unpriced and never guesses", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA");
    addSignal(db, { ticker: "AAA" });
    // The calendar says 12-11 traded, but the file stops at the snapshot day.
    const prices = fakePrices(seriesFor({ AAA: [100], SPY: [100], XLK: [100] }, DAY));
    await runDaily(db, base(prices, NOW));
    await runDaily(db, base(prices, at("2026-12-11")));

    const position = db.prepare("SELECT * FROM paper_positions").get();
    assert.equal(position.state, "unpriced");
    assert.match(position.unpriced_reason, /unpriced entry 2026-12-11/);
    assert.equal(position.entry_close, null);
    const cohort = db.prepare("SELECT * FROM cohorts WHERE horizon_days = 5").get();
    assert.equal(cohort.state, "unpriced");
    assert.equal(cohort.entry_close, null);

    // The whole horizon can pass with no fill: still no outcome.
    await runDaily(db, base(prices, at("2026-12-18")));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outcomes").get().n, 0);
  } finally {
    db.close();
  }
});

test("every live signal opens 5- and 20-day cohorts, and a result waits for its exact close", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA");
    addIssuer(db, "BBB", { sector: "Oil & gas" });
    addSignal(db, { ticker: "AAA", accession: "acc-bull" });
    addSignal(db, { ticker: "BBB", direction: "bearish", accession: "acc-bear", price: 200, value: 2_000_000 });

    const prices = fakePrices(seriesFor({ AAA: [100, 101, 102, 103, 104, 105, 110, 111], BBB: [200, 198, 196, 194, 192, 190, 185, 180], SPY: [100, 101, 102, 103, 104, 105, 106, 107], XLK: [100, 101, 102, 103, 104, 105, 106, 107], XLE: [100, 100, 100, 100, 100, 100, 100, 100] }));
    await runDaily(db, base(prices, NOW));

    const cohorts = db.prepare("SELECT * FROM cohorts ORDER BY ticker, horizon_days").all();
    assert.equal(cohorts.length, 4);
    assert.deepEqual([...new Set(cohorts.map((c) => c.horizon_days))].sort((a, b) => a - b), [5, 20]);
    for (const cohort of cohorts) {
      assert.equal(cohort.entry_date, nextTradingDay(DAY));
      assert.equal(cohort.exit_date, addTradingDays(cohort.entry_date, cohort.horizon_days));
      assert.equal(cohort.accession, cohort.ticker === "AAA" ? "acc-bull" : "acc-bear");
    }

    const entryDay = nextTradingDay(DAY);
    const closeDay = addTradingDays(entryDay, 5);
    await runDaily(db, base(prices, at(entryDay)));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outcomes").get().n, 0, "an open horizon has no result");

    await runDaily(db, base(prices, at(closeDay)));
    let outcome = db.prepare("SELECT o.* FROM outcomes o JOIN cohorts c ON c.id = o.cohort_id WHERE c.ticker = 'AAA'").get();
    assert.ok(outcome, "the result exists once the horizon close is in");
    const fiveDay = db.prepare("SELECT * FROM cohorts WHERE horizon_days = 5 ORDER BY ticker").all();
    assert.ok(fiveDay.every((row) => row.state === "closed"));

    const bar = (ticker, day) => db.prepare("SELECT close FROM price_bars WHERE ticker = ? AND d = ?").get(ticker, day).close;
    const expected = (bar("AAA", closeDay) / bar("AAA", entryDay) - 1) - 0.0015
      - (bar("SPY", closeDay) / bar("SPY", entryDay) - 1);
    assert.equal(outcome.hit, 1);
    assert.ok(Math.abs(outcome.excess_return - expected) < 1e-9, "direction-signed, costed, minus SPY");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts WHERE horizon_days = 20 AND state = 'open'").get().n, 2);
  } finally {
    db.close();
  }
});

test("books take the top ten at the floor, equal weight, without compounding", async () => {
  const db = liveDb();
  try {
    // Eleven ranked rows: ten clear the floor, one is below it.
    db.prepare("INSERT INTO ledger_days(d, created_at, rules_version) VALUES(?,?,'ledger-1')").run(DAY, NOW.toISOString());
    for (let i = 0; i < 11; i++) {
      const ticker = `T${String(i).padStart(2, "0")}`;
      db.prepare(`INSERT INTO daily_ranks(d, ticker, aix, tier, direction, components_json, rank,
        methodology_version, created_at) VALUES(?,?,?,?,?,?,?,'aix-3',?)`)
        .run(DAY, ticker, 90 - i, "critical", "bullish", JSON.stringify({ priced: true, book_eligible: true }), i + 1, NOW.toISOString());
    }
    db.prepare(`UPDATE daily_ranks SET aix = 57 WHERE ticker = 'T10'`).run();

    await runLedgerDay(db, { day: DAY, now: NOW });
    const book = db.prepare("SELECT * FROM paper_books WHERE side = 'long'").get();
    assert.equal(book.notional, 100_000);
    const held = db.prepare("SELECT * FROM paper_positions WHERE horizon_days = 5 ORDER BY rank").all();
    assert.equal(held.length, 10);
    assert.deepEqual(held.map((row) => row.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_positions WHERE ticker = 'T10'").get().n, 0);
  } finally {
    db.close();
  }
});

test("a name whose components are unpriced never enters a book", async () => {
  const db = liveDb();
  try {
    db.prepare("INSERT INTO ledger_days(d, created_at, rules_version) VALUES(?,?,'ledger-1')").run(DAY, NOW.toISOString());
    for (const [ticker, bookEligible] of [["AAA", true], ["BBB", false]]) {
      db.prepare(`INSERT INTO daily_ranks(d, ticker, aix, tier, direction, components_json, rank,
        methodology_version, created_at) VALUES(?,?,95,'critical','bullish',?,1,'aix-3',?)`)
        .run(DAY, ticker, JSON.stringify({ priced: bookEligible, book_eligible: bookEligible }), NOW.toISOString());
    }
    await runLedgerDay(db, { day: DAY, now: NOW });
    assert.deepEqual(db.prepare("SELECT DISTINCT ticker FROM paper_positions").all().map((row) => row.ticker), ["AAA"]);
  } finally {
    db.close();
  }
});

test("the snapshot is materialised once; a later rebuild does not rewrite it", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA");
    addSignal(db, { ticker: "AAA" });
    const prices = fakePrices(seriesFor({ AAA: [100], SPY: [100], XLK: [100] }));
    await runDaily(db, base(prices, NOW));
    const first = db.prepare("SELECT * FROM daily_ranks").all();

    // A rebuild of the same day after the evidence changed (a much bigger trade and a new close).
    db.prepare("UPDATE signals SET value_usd = 5000000, shares = 50000").run();
    db.prepare("INSERT OR REPLACE INTO price_bars(ticker, d, close, retrieved_at) VALUES('AAA','2026-12-10',500,?)").run(NOW.toISOString());
    await runDaily(db, base(prices, NOW));

    const second = db.prepare("SELECT * FROM daily_ranks").all();
    assert.equal(second.length, first.length);
    assert.equal(second[0].aix, first[0].aix);
    assert.equal(second[0].components_json, first[0].components_json);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ledger_days").get().n, 1);
  } finally {
    db.close();
  }
});

test("a superseded source row leaves new snapshots but keeps its cohort, with an appended correction", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA");
    addSignal(db, { ticker: "AAA", accession: "acc-old" });
    const prices = fakePrices(seriesFor({ AAA: [100], SPY: [100], XLK: [100] }));
    await runDaily(db, base(prices, NOW));
    await runDaily(db, base(prices, at("2026-12-11")));

    const before = db.prepare("SELECT * FROM cohorts WHERE horizon_days = 5").get();
    assert.equal(before.state, "open");
    assert.equal(before.entry_close, 100);

    db.prepare("UPDATE signals SET superseded_by = 'acc-amended' WHERE accession = 'acc-old'").run();
    await runDaily(db, base(prices, at("2026-12-14")));

    const after = db.prepare("SELECT * FROM cohorts WHERE id = ?").get(before.id);
    assert.equal(after.entry_close, before.entry_close, "a fill is never rewritten");
    assert.equal(after.entry_date, before.entry_date);
    assert.ok(after.superseded_at);
    assert.equal(after.superseded_by, "acc-amended");

    const event = db.prepare("SELECT * FROM ledger_events WHERE cohort_id = ?").get(before.id);
    assert.equal(event.kind, "cohort_superseded");
    assert.equal(event.accession, "acc-old");

    assert.equal(db.prepare("SELECT ranked_count FROM ledger_days WHERE d = '2026-12-14'").get().ranked_count, 0);
    // A second correction pass does not log the same event twice.
    await runDaily(db, base(prices, at("2026-12-15")));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ledger_events WHERE cohort_id = ?").get(before.id).n, 1);
  } finally {
    db.close();
  }
});

test("the price stage fetches SPY and the issuer's sector ETF alongside the universe", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA", { sector: "Software" });
    addSignal(db, { ticker: "AAA" });
    const prices = fakePrices(seriesFor({ AAA: [100], SPY: [100], XLK: [100] }));
    await runDaily(db, base(prices, NOW));
    assert.ok(prices.calls.includes("SPY"));
    assert.ok(prices.calls.includes("XLK"));
    const cohort = db.prepare("SELECT benchmark_symbol, sector_symbol FROM cohorts WHERE horizon_days = 5").get();
    assert.deepEqual({ ...cohort }, { benchmark_symbol: "SPY", sector_symbol: "XLK" });
  } finally {
    db.close();
  }
});

test("outcomes carry excess against SPY and the sector ETF plus drawdown and IC", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA", { sector: "Software" });
    addSignal(db, { ticker: "AAA", price: 100, shares: 10_000, value: 1_000_000 });
    const flat = (exit) => [100, 100, 100, 100, 100, 100, exit];
    const days = seriesFor({ AAA: flat(110), SPY: flat(102), XLK: flat(101) });
    const prices = fakePrices(days);
    await runDaily(db, base(prices, NOW));
    const entryDay = nextTradingDay(DAY);
    const closeDay = addTradingDays(entryDay, 5);
    await runDaily(db, base(prices, at(entryDay)));
    await runDaily(db, base(prices, at(closeDay)));

    const outcome = db.prepare("SELECT * FROM outcomes WHERE cohort_id IS NOT NULL").get();
    const bar = (ticker, day) => db.prepare("SELECT close FROM price_bars WHERE ticker = ? AND d = ?").get(ticker, day).close;
    const issuerGross = bar("AAA", closeDay) / bar("AAA", entryDay) - 1;
    const spy = bar("SPY", closeDay) / bar("SPY", entryDay) - 1;
    const sector = bar("XLK", closeDay) / bar("XLK", entryDay) - 1;
    assert.ok(Math.abs(outcome.issuer_return - (issuerGross - 0.0015)) < 1e-9, "cost is charged on the issuer leg");
    assert.ok(Math.abs(outcome.benchmark_return - spy) < 1e-9);
    assert.ok(Math.abs(outcome.excess_return - (issuerGross - 0.0015 - spy)) < 1e-9);
    assert.ok(Math.abs(outcome.sector_return - sector) < 1e-9);
    assert.ok(Math.abs(outcome.sector_excess_return - (issuerGross - 0.0015 - sector)) < 1e-9);
    assert.equal(outcome.benchmark_symbol, "SPY");
    assert.equal(outcome.sector_symbol, "XLK");

    const metrics = ledgerMetrics(db);
    assert.equal(metrics.cohorts[5].n, 1);
    assert.equal(metrics.cohorts[5].hit_rate, 1);
    assert.equal(metrics.cohorts[20].n, 0);
    assert.equal(metrics.cohorts[5].ic, null, "one pair cannot rank");
    assert.ok(metrics.books.long.drawdown >= 0 && metrics.books.long.drawdown <= 1);
  } finally {
    db.close();
  }
});

test("the engine read reports IC, hit rate and drawdown over closed rows only", async () => {
  const db = liveDb();
  try {
    const stamp = NOW.toISOString();
    for (const day of [DAY, "2026-12-11", "2026-12-18"]) {
      db.prepare("INSERT INTO ledger_days(d, created_at, rules_version) VALUES(?,?,'ledger-1')").run(day, stamp);
    }
    // Two closed cohorts with opposite excess: AIX ranks against the outcome, IC = -1.
    for (const [ticker, aix, excess] of [["AAA", 60, 0.05], ["BBB", 90, -0.02]]) {
      db.prepare(`INSERT INTO cohorts(row_key, ticker, direction, kind, observed_at, entry_date,
        entry_close, horizon_days, exit_date, exit_close, state, created_at, aix, excess_return,
        rules_version) VALUES(?,?,'bullish','open_market_buy',?,?,100,5,?,110,'closed',?,?,?,'ledger-1')`)
        .run(`rk-${ticker}`, ticker, DAY, DAY, "2026-12-18", stamp, aix, excess);
    }
    db.prepare(`INSERT INTO cohorts(row_key, ticker, direction, kind, observed_at, entry_date,
      entry_close, horizon_days, state, created_at, excess_return, rules_version)
      VALUES('rk-CCC','CCC','bullish','open_market_buy',?,?,NULL,5,'unpriced',?,0.9,'ledger-1')`)
      .run(DAY, DAY, stamp);

    // One winning and one losing long position on one book: the curve has a drawdown.
    db.prepare("INSERT INTO paper_books(d, side, rules_version, created_at) VALUES(?, 'long', 'ledger-1', ?)").run(DAY, stamp);
    const bookId = db.prepare("SELECT id FROM paper_books").get().id;
    for (const [ticker, exitClose, excess] of [["AAA", 110, 0.08], ["BBB", 90, -0.12]]) {
      db.prepare(`INSERT INTO paper_positions(book_id, ticker, rank, aix, direction, entry_date,
        entry_close, horizon_days, exit_date, exit_close, state, created_at, excess_return,
        issuer_return, rules_version) VALUES(?,?,1,90,'bullish',?,100,5,?,?,'closed',?,?,?,'ledger-1')`)
        .run(bookId, ticker, DAY, "2026-12-18", exitClose, stamp, excess, exitClose / 100 - 1);
      db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES(?,?,?,?)").run(ticker, DAY, 100, stamp);
      db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES(?,?,?,?)").run(ticker, "2026-12-18", exitClose, stamp);
    }

    const metrics = ledgerMetrics(db);
    assert.equal(metrics.cohorts[5].n, 2, "the unpriced cohort is excluded");
    assert.equal(metrics.cohorts[5].hit_rate, 0.5);
    assert.equal(metrics.cohorts[5].ic, -1);
    assert.equal(metrics.cohorts[5].ic_n, 2);
    assert.ok(metrics.books.long.drawdown > 0);
    assert.ok(metrics.books.long.n === 2);
  } finally {
    db.close();
  }
});

test("a calibration row informs scoring but opens no cohort or pick", async () => {
  const db = liveDb();
  try {
    addIssuer(db, "AAA");
    addSignal(db, { ticker: "AAA", accession: "acc-calibration", calibration: true });
    const prices = fakePrices(seriesFor({ AAA: [100], SPY: [100], XLK: [100] }));

    await runDaily(db, base(prices, NOW));

    // The night still materialises: the row is real evidence, just not a forward ledger position.
    assert.ok(db.prepare("SELECT * FROM ledger_days WHERE d = ?").get(DAY));
    assert.equal(db.prepare("SELECT ranked_count FROM ledger_days WHERE d = ?").get(DAY).ranked_count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_books").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_positions").get().n, 0);

    // A current signal on the same night still opens its two cohorts.
    addIssuer(db, "BBB");
    addSignal(db, { ticker: "BBB", accession: "acc-forward" });
    await runDaily(db, base(prices, at("2026-12-11")));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts WHERE ticker = 'BBB'").get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM cohorts WHERE ticker = 'AAA'").get().n, 0);
  } finally {
    db.close();
  }
});

test("the demo desk stays out of the ledger", async () => {
  const db = openDb(":memory:");
  try {
    await runDaily(db, { transport: fakeSec(), now: NOW, rawDir: null });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ledger_days").get().n, 0);
  } finally {
    db.close();
  }
});
