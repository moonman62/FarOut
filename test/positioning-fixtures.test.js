// Ticket 09: the committed positioning fixture set. Every threshold and edge branch is a file and
// is driven through the real seam — intake, the source parser and store, the corpus gate and the
// ledger — with no network. The OCC fixture names deliberately avoid the two 06 history files.
//
// The set covers: quiet (two different floors), the exact change/float/cover threshold, the
// 999.99 days-to-cover sentinel, flattened class shares, an ETF lookalike, a revision/split flag,
// OCC volume thresholds on both sides and thin open-interest coverage. A fixture is only useful if
// its branch is observable end to end, so each case also asserts the gate and its ledger
// consequence instead of stopping at the parser.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { intakeCandidate } from "../src/intake.js";
import { finraSource } from "../src/sources/finra.js";
import { getSource } from "../src/sources/index.js";
import {
  alertEligible, ledgerEligible, scoreIssuer
} from "../src/scoring.js";
import { recordStoreAlerts, replayAlertsForSignals } from "../src/alerts.js";
import { runLedgerDay } from "../src/ledger-run.js";
import {
  ingestSignal, occPriorSessions, upsertIssuerStub, upsertOccObservation
} from "../src/repo.js";
import { LIVE_METHODOLOGY_VERSION, POSITIONING_BOOK_AIX } from "../src/config.js";

const SETTLEMENT = "2026-11-30";
const PUBLICATION = "2026-12-09";
const PRIOR_SETTLEMENT = "2026-11-13";
const PRIOR_PUBLICATION = "2026-11-24";
const AT = `${PUBLICATION}T22:00:00.000Z`;
const NOW = new Date(AT);
const OCC_DAY = "2026-12-11";
const OCC_PUBLICATION = "2026-12-14";
const OCC_AT = `${OCC_PUBLICATION}T22:00:00.000Z`;
const OCC_NOW = new Date(OCC_AT);

const read = (sub, name) => readFileSync(new URL(`./fixtures/${sub}/${name}`, import.meta.url), "utf8");

const BRKB = { cik: "0001067983", ticker: "BRK-B", name: "Berkshire Hathaway Inc.", float: 20_000_000 };
const BRKC = { cik: "0000093751", ticker: "BRK-C", name: "Berkshire Hathaway Inc. Class C", float: 10_000_000 };
const BRKW = { cik: "0001850001", ticker: "BRKW", name: "Tidal ETF Trust", float: 10_000_000 };
const SPY = { cik: "0000884394", ticker: "SPY", name: "SPDR S&P 500 ETF Trust", float: 900_000_000 };
const QQQ = { cik: "0001067839", ticker: "QQQ", name: "Invesco QQQ Trust", float: 600_000_000 };
const IBM = { cik: "0000051143", ticker: "IBM", name: "IBM Inc", float: 900_000_000 };
const UNIVERSES = {
  quiet: [BRKB, SPY],
  threshold: [BRKB, SPY],
  sentinel: [BRKB],
  "class-share": [BRKB, BRKC],
  etf: [BRKW, SPY, QQQ],
  revision: [BRKB]
};

function liveDb(entries, { watch = entries.map((entry) => entry.ticker) } = {}) {
  const db = openDb(":memory:", { mode: "live" });
  for (const entry of entries) {
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES(?, ?, ?, 'NYSE', 'committed', ?, ?)`).run(entry.cik, entry.ticker, entry.name, AT, AT);
    db.prepare(`INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares,
      avg_volume, price, price_5d_ago, description)
      VALUES(?, ?, 'Financials', 'Test', ?, 1, ?, 0, 100, 100, 'fixture')`)
      .run(entry.ticker, entry.name, entry.cik, entry.float);
  }
  for (const ticker of watch) {
    db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?)").run(ticker, null, AT);
  }
  return db;
}

function bar(db, ticker, day, close = 100) {
  db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES(?,?,?,?)")
    .run(ticker, day, close, `${day}T22:00:00.000Z`);
}

const candidate = (over = {}) => ({
  source_id: "finra-short",
  external_id: SETTLEMENT,
  subject: "publication",
  form: "SHORT-INTEREST",
  settlement_date: SETTLEMENT,
  publication_date: PUBLICATION,
  accepted_at: `${PUBLICATION}T12:00:00.000Z`,
  ...over
});

function transportFor(file) {
  const prior = read("finra", "prior-base.csv");
  const current = read("finra", file);
  return {
    async shortInterest({ settlementDate }) {
      assert.ok([PRIOR_SETTLEMENT, SETTLEMENT].includes(settlementDate));
      return {
        bytes: Buffer.from(settlementDate === PRIOR_SETTLEMENT ? prior : current, "utf8"),
        name: `${settlementDate}.csv`
      };
    }
  };
}

async function storeCycle(db, transport, rawDir, { settlement = SETTLEMENT, publication = PUBLICATION } = {}) {
  return intakeCandidate({
    db,
    source: finraSource,
    transport,
    at: `${publication}T12:00:00.000Z`,
    rawDir,
    refetchKnown: true
  }, candidate({ external_id: settlement, settlement_date: settlement, publication_date: publication }));
}

/** Store the retained prior cycle and the case cycle through intake, returning only case signals. */
async function runFinraCase(name, file, { aliases = [] } = {}) {
  const db = liveDb(UNIVERSES[name]);
  const rawDir = mkdtempSync(join(tmpdir(), `farout-fixture-${name}-`));
  for (const entry of UNIVERSES[name]) bar(db, entry.ticker, PUBLICATION);
  for (const alias of aliases) {
    db.prepare(`INSERT INTO ticker_aliases(symbol, cik, ticker, updated_at) VALUES(?,?,?,?)`)
      .run(alias.symbol, alias.cik, alias.ticker, AT);
  }
  const transport = transportFor(file);
  try {
    const prior = await storeCycle(db, transport, rawDir, {
      settlement: PRIOR_SETTLEMENT, publication: PRIOR_PUBLICATION
    });
    assert.equal(prior.outcome, "parsed");
    const result = await storeCycle(db, transport, rawDir);
    assert.equal(result.outcome, "parsed");
    const signals = db.prepare("SELECT * FROM signals ORDER BY ticker").all();
    return { db, signals, result, rawDir };
  } catch (err) {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
    throw err;
  }
}

const alerts = (db) => db.prepare("SELECT * FROM alerts ORDER BY id").all();
const cohorts = (db) => db.prepare("SELECT COUNT(*) n FROM cohorts").get().n;
const POSITIONING_KINDS = [
  "short_interest_surge", "short_interest_drop", "unusual_call_volume",
  "unusual_put_volume", "options_skew_bullish", "options_skew_bearish"
];
const positioningCohorts = (db) => db.prepare(
  `SELECT COUNT(*) n FROM cohorts WHERE kind IN (${POSITIONING_KINDS.map(() => "?").join(",")})`
).get(...POSITIONING_KINDS).n;

/** A priced, same-direction second-lens peer so the book gate can open. */
function secondLens(db, ticker, observed = PUBLICATION) {
  upsertIssuerStub(db, { ticker, name: ticker, cik: "" });
  ingestSignal(db, {
    external_id: `peer-${ticker}-${observed}`,
    row_key: `peer-${ticker}-${observed}`,
    ticker,
    actor_id: null,
    lens: "insiders",
    kind: "open_market_buy",
    direction: "bullish",
    title: `Peer buy for ${ticker}`,
    detail: "A priced peer from another lens.",
    strength: 3,
    informed_at: observed,
    observed_at: `${observed}T12:00:00.000Z`,
    source_kind: "sec_form4",
    source_ref: `peer-${ticker}`,
    source_url: "https://example.test/peer",
    source: "live",
    provenance_quality: 0.9,
    crowding: 0.1,
    price_at_disclosure: 100,
    price_usd: 100,
    price_fallback: 1,
    eligibility_rule: "always",
    excerpt: "{}"
  });
}

function issuerSignals(db, ticker) {
  return db.prepare("SELECT * FROM signals WHERE ticker = ? ORDER BY id").all(ticker);
}

function scored(db, ticker, signals = issuerSignals(db, ticker)) {
  return scoreIssuer(
    { ticker, name: ticker, sector: null }, signals, NOW, 100, new Map(),
    { version: LIVE_METHODOLOGY_VERSION }
  );
}

/** Assert the structural gate: lone refused, second lens and high AIX both open it. */
function assertGate(db, ticker) {
  const [signal] = issuerSignals(db, ticker);
  assert.equal(alertEligible(signal, { peers: [], aix: 40 }), false, "a lone print is no alert");
  assert.equal(alertEligible(signal, { peers: [], aix: POSITIONING_BOOK_AIX }), true, "high AIX opens it");
  assert.equal(alertEligible(signal, { peers: [], aix: POSITIONING_BOOK_AIX - 1 }), false);
  secondLens(db, ticker);
  assert.equal(alertEligible(signal, { peers: issuerSignals(db, ticker), aix: 40 }), true,
    "a same-direction second lens opens it");
  assert.equal(scored(db, ticker).components.book_eligible, true);
}

async function driveLedger(db, day, now) {
  await runLedgerDay(db, { day, now });
}

/* ---------------------------------------------------------------- coverage */

test("the fixture set has one file per required branch and none reuse a 06 name", () => {
  const required = [
    "cycle-quiet.csv", "cycle-threshold.csv", "cycle-sentinel.csv",
    "cycle-class-share.csv", "cycle-etf.csv", "cycle-revision.csv"
  ];
  for (const name of required) assert.ok(read("finra", name).length, name);
  for (const name of ["report-quiet.json", "report-threshold.json", "report-thin-oi.json", "report-etf.json"]) {
    assert.ok(read("occ", name).length, name);
  }
  assert.ok(read("occ", "baseline-20-sessions.json").length);
  const occNames = readdirSync(new URL("./fixtures/occ/", import.meta.url));
  const forbidden = ["history-10-cold-start.json", "history-20-null-spot.json"];
  for (const name of forbidden) assert.ok(occNames.includes(name), name);
  assert.ok(!required.includes("history-10-cold-start.json"));
  assert.ok(!required.includes("history-20-null-spot.json"));
});

/* ------------------------------------------------------------ FINRA cases */

test("quiet: a 19.99% change and a 1.99-day cover both stay silent", async () => {
  const { db, signals, rawDir } = await runFinraCase("quiet", "cycle-quiet.csv");
  try {
    assert.deepEqual(signals, []);
    assert.deepEqual(alerts(db), []);
    await driveLedger(db, PUBLICATION, NOW);
    assert.equal(cohorts(db), 0);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("threshold: 20% change, 0.5% float and 2 days fire; strength 4 alerts once corroborated", async () => {
  const { db, signals, rawDir } = await runFinraCase("threshold", "cycle-threshold.csv");
  try {
    assert.deepEqual(signals.map((row) => row.ticker), ["BRK-B", "SPY"]);
    const brk = signals.find((row) => row.ticker === "BRK-B");
    assert.equal(brk.ratio, 1);
    assert.equal(brk.strength, 1, "the exact floor is one threshold multiple");
    const spy = signals.find((row) => row.ticker === "SPY");
    assert.equal(spy.ratio, 8, "160% is eight 20% units");
    assert.equal(spy.strength, 5);

    assertGate(db, "SPY");
    // Intake already recorded no alert because no peer existed yet; the peer makes the strength-4
    // side alert and leaves the strength-1 side below the floor.
    replayAlertsForSignals(db, issuerSignals(db, "SPY"), { at: AT });
    const rows = alerts(db);
    assert.equal(rows.length, 1, "only the strength-4 side alerts");
    assert.equal(rows[0].ticker, "SPY");

    const spyScore = scored(db, "SPY");
    await driveLedger(db, PUBLICATION, NOW);
    assert.equal(positioningCohorts(db), 4, "both priced signals open two cohorts");
    const book = spyScore.components.book_eligible && spyScore.aix >= 58 ? 2 : 0;
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_positions").get().n, book,
      "the book follows the gate and the AIX floor, not the cohort path");
    await driveLedger(db, PUBLICATION, NOW);
    assert.equal(positioningCohorts(db), 4, "a rerun adds nothing");
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("sentinel: 999.99 days-to-cover with zero ADV is carried and named, not clamped", async () => {
  const { db, signals, rawDir } = await runFinraCase("sentinel", "cycle-sentinel.csv");
  try {
    assert.equal(signals.length, 1);
    assert.equal(signals[0].days_to_cover, 999.99);
    assert.match(signals[0].detail, /999\.99 sentinel \/ zero ADV/);
    assertGate(db, "BRK-B");
    await driveLedger(db, PUBLICATION, NOW);
    assert.equal(positioningCohorts(db), 2);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("class shares: an exchange-file alias maps a sibling class to the universe CIK", async () => {
  const { db, signals, rawDir } = await runFinraCase("class-share", "cycle-class-share.csv", {
    aliases: [
      { symbol: "BRKA", cik: BRKB.cik, ticker: "BRK-A" },
      { symbol: "BRK-A", cik: BRKB.cik, ticker: "BRK-A" },
      { symbol: "BRKB", cik: BRKB.cik, ticker: "BRK-B" },
      { symbol: "BRK-B", cik: BRKB.cik, ticker: "BRK-B" }
    ]
  });
  try {
    assert.deepEqual(signals.map((row) => row.ticker), ["BRK-B", "BRK-B", "BRK-C"]);
    assert.deepEqual(
      signals.filter((row) => row.ticker === "BRK-B").map((row) => JSON.parse(row.excerpt).symbol).sort(),
      ["BRKA", "BRKB"],
      "both the alias and the exact class row emit on BRK-B"
    );
    const cik = (ticker) => db.prepare("SELECT cik FROM issuers WHERE ticker = ?").get(ticker).cik;
    assert.equal(cik("BRK-B"), BRKB.cik, "BRKA and BRKB land on the committed BRK-B issuer");
    assert.notEqual(cik("BRK-C"), cik("BRK-B"));
    assert.ok(!signals.some((row) => row.ticker === "BRK-A"), "an unmapped sibling class is quiet");
    assert.ok(!signals.some((row) => row.ticker === "BRK"), "the non-universe BRK row emits nothing");
    assertGate(db, "BRK-B");
    assertGate(db, "BRK-C");
    await driveLedger(db, PUBLICATION, NOW);
    assert.equal(positioningCohorts(db), 6, "three priced signals open two cohorts each");
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("ETF: an ETF that looks like a class share keeps its own identity and its own signal", async () => {
  const { db, signals, rawDir } = await runFinraCase("etf", "cycle-etf.csv");
  try {
    assert.deepEqual(signals.map((row) => row.ticker), ["BRKW", "SPY"]);
    const cik = (ticker) => db.prepare("SELECT cik FROM issuers WHERE ticker = ?").get(ticker).cik;
    assert.equal(cik("BRKW"), BRKW.cik);
    assert.equal(cik("SPY"), SPY.cik);
    assert.ok(!signals.some((row) => row.ticker === "QQQ"), "a 2% ETF move stays quiet");
    assertGate(db, "BRKW");
    await driveLedger(db, PUBLICATION, NOW);
    assert.equal(positioningCohorts(db), 4);
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

test("revision flag: an R/S row is carried as reported and still fires", async () => {
  const { db, signals, rawDir } = await runFinraCase("revision", "cycle-revision.csv");
  try {
    assert.equal(signals.length, 1);
    const excerpt = JSON.parse(signals[0].excerpt);
    assert.equal(excerpt.revision, true);
    assert.equal(excerpt.stock_split, true);
    assert.equal(excerpt.current_short, 1_300_000, "a split flag never divides the reported position");
    assertGate(db, "BRK-B");
  } finally {
    db.close();
    rmSync(rawDir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------- OCC cases */

function seedBaseline(db, symbol) {
  for (const row of JSON.parse(read("occ", "baseline-20-sessions.json"))) {
    if (row.symbol !== symbol) continue;
    upsertOccObservation(db, {
      symbol,
      report_date: row.report_date,
      publication_date: row.report_date,
      fetched_at: AT,
      call_volume: row.call_volume,
      put_volume: row.put_volume,
      call_open_interest: row.call_open_interest,
      put_open_interest: row.put_open_interest,
      series: [],
      series_count: 0,
      spot: null,
      spot_source: "none",
      created_at: AT
    });
  }
}

function occCandidate(report) {
  return {
    source_id: "occ-options",
    external_id: `${report.symbol}-${report.report_date}`,
    subject: report.symbol,
    symbol: report.symbol,
    report_date: report.report_date,
    informed_at: report.report_date,
    publication_date: OCC_PUBLICATION,
    accepted_at: OCC_AT
  };
}

async function runOccCase(db, file) {
  const report = JSON.parse(read("occ", file));
  const transport = {
    async getSymbolReport(symbol, day) {
      assert.equal(symbol, report.symbol);
      assert.equal(day, report.report_date);
      return { ok: true, fromCache: false, document: report };
    }
  };
  return intakeCandidate({
    db, source: getSource("occ-options"), transport, at: OCC_AT, rawDir: null, refetchKnown: true
  }, occCandidate(report));
}

test("OCC quiet: 3,999 against a 1,000 median emits nothing", async () => {
  const db = liveDb([IBM]);
  try {
    seedBaseline(db, "IBM");
    bar(db, "IBM", OCC_DAY, 100);
    const result = await runOccCase(db, "report-quiet.json");
    assert.equal(result.outcome, "parsed");
    assert.deepEqual(result.row_keys, []);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
    assert.deepEqual(alerts(db), []);
    assert.match(db.prepare("SELECT note FROM filings_inbox").get().note, /no side past four times/);
    await driveLedger(db, OCC_PUBLICATION, OCC_NOW);
    assert.equal(cohorts(db), 0);
  } finally {
    db.close();
  }
});

test("OCC threshold: 4x and 8x both fire, the 8x side is strength 4 and alerts once corroborated", async () => {
  const db = liveDb([IBM]);
  try {
    seedBaseline(db, "IBM");
    bar(db, "IBM", OCC_DAY, 100);
    const result = await runOccCase(db, "report-threshold.json");
    assert.equal(result.outcome, "parsed");
    const signalRows = db.prepare("SELECT * FROM signals ORDER BY kind").all();
    assert.deepEqual(signalRows.map((row) => row.kind), ["unusual_call_volume", "unusual_put_volume"]);
    assert.equal(signalRows.find((row) => row.kind === "unusual_call_volume").ratio, 4);
    assert.equal(signalRows.find((row) => row.kind === "unusual_call_volume").strength, 2);
    assert.equal(signalRows.find((row) => row.kind === "unusual_put_volume").ratio, 8);
    assert.equal(signalRows.find((row) => row.kind === "unusual_put_volume").strength, 4);

    const [call] = signalRows.filter((row) => row.kind === "unusual_call_volume");
    assert.equal(alertEligible(call, { peers: [], aix: 40 }), false);
    assert.equal(alertEligible(call, { peers: [], aix: POSITIONING_BOOK_AIX }), true);

    secondLens(db, "IBM", OCC_DAY);
    const rows = issuerSignals(db, "IBM");
    assert.equal(alertEligible(call, { peers: rows, aix: 40 }), true);
    assert.equal(scored(db, "IBM").components.book_eligible, true);
    replayAlertsForSignals(db, rows, { at: OCC_AT });
    const alertRows = alerts(db);
    assert.equal(alertRows.length, 1, "the call and put sides share the publication-day alert");
    assert.equal(alertRows[0].count, 1, "only the strength-4 put qualifies");

    const ibmScore = scored(db, "IBM");
    await driveLedger(db, OCC_PUBLICATION, OCC_NOW);
    assert.equal(positioningCohorts(db), 4);
    const book = ibmScore.components.book_eligible && ibmScore.aix >= 58 ? 2 : 0;
    assert.equal(db.prepare("SELECT COUNT(*) n FROM paper_positions").get().n, book);
  } finally {
    db.close();
  }
});

test("OCC thin OI: volume still fires and every row says why skew is unavailable", async () => {
  const db = liveDb([IBM]);
  try {
    seedBaseline(db, "IBM");
    bar(db, "IBM", OCC_DAY, 100);
    const result = await runOccCase(db, "report-thin-oi.json");
    assert.equal(result.outcome, "parsed");
    const signalRows = db.prepare("SELECT * FROM signals ORDER BY id").all();
    assert.deepEqual(signalRows.map((row) => row.kind), ["unusual_call_volume", "unusual_put_volume"]);
    for (const row of signalRows) {
      assert.match(row.detail, /skew unavailable/);
      assert.match(JSON.parse(row.excerpt).skew, /unavailable/);
    }
    assert.ok(!signalRows.some((row) => row.kind.startsWith("options_skew")));
    assert.match(db.prepare("SELECT note FROM filings_inbox").get().note, /skew unavailable/);
    assert.equal(ledgerEligible(signalRows[0]), true, "coverage is thin, not the signal");
    await driveLedger(db, OCC_PUBLICATION, OCC_NOW);
    assert.equal(positioningCohorts(db), 4);
    await driveLedger(db, OCC_PUBLICATION, OCC_NOW);
    assert.equal(positioningCohorts(db), 4);
  } finally {
    db.close();
  }
});

test("OCC ETF: an ETF report keeps its own ticker through intake and signalling", async () => {
  const db = liveDb([SPY], { watch: [] });
  try {
    seedBaseline(db, "SPY");
    bar(db, "SPY", OCC_DAY, 600);
    const result = await runOccCase(db, "report-etf.json");
    assert.equal(result.outcome, "parsed");
    const signalRows = db.prepare("SELECT * FROM signals ORDER BY kind").all();
    assert.ok(signalRows.length >= 1);
    assert.ok(signalRows.every((row) => row.ticker === "SPY"));
    assert.equal(db.prepare("SELECT cik FROM issuers WHERE ticker = 'SPY'").get().cik, SPY.cik);
    assert.ok(occPriorSessions(db, "SPY", OCC_DAY).length === 20, "the baseline stays per-symbol");
  } finally {
    db.close();
  }
});
