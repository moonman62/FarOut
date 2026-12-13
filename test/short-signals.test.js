// Short-interest signals are a threshold read of the official FINRA cycle, mapped to the universe
// only by an exact symbol. The source contract is the seam: a fake transport feeds the intake path,
// the prior cycle is retained raw bytes, and every signal carries its publication day as
// `observed_at` so scoring ages the print on publication, never on settlement.
//
// Class shares are the reason the symbol is not trusted as a ticker: FINRA flattens `BRK.B` to
// `BRKB`, so the mapping runs through the universe and a flattened form can never prefix a
// different issuer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { intakeCandidate } from "../src/intake.js";
import { publicationDateFor } from "../src/finra.js";
import { finraSource } from "../src/sources/finra.js";
import { getSignal } from "../src/repo.js";
import { scoreSignal } from "../src/scoring.js";
import { LIVE_METHODOLOGY_VERSION } from "../src/config.js";

const SETTLEMENT = "2026-11-30";
const PUBLICATION = publicationDateFor(SETTLEMENT); // 2026-12-09
const PRIOR_SETTLEMENT = "2026-11-13";
const PRIOR_PUBLICATION = publicationDateFor(PRIOR_SETTLEMENT);
const AT = `${PUBLICATION}T22:00:00.000Z`;

const row = (over = {}) => ({
  stockSplitFlag: null,
  previousShortPositionQuantity: 1_000_000,
  averageDailyVolumeQuantity: 500_000,
  issueName: "Berkshire Hathaway Inc.",
  currentShortPositionQuantity: 1_300_000,
  changePreviousNumber: 300_000,
  accountingYearMonthNumber: 20261130,
  settlementDate: SETTLEMENT,
  marketClassCode: "NYSE",
  symbolCode: "BRKB",
  daysToCoverQuantity: 5,
  issuerServicesGroupExchangeCode: "A",
  revisionFlag: null,
  changePercent: 30,
  ...over
});

const cycle = (rows) => Buffer.from(JSON.stringify(rows), "utf8");

function fakeTransport({ current = [row()], prior = [row({
  symbolCode: "BRKB",
  settlementDate: PRIOR_SETTLEMENT,
  currentShortPositionQuantity: 1_000_000,
  previousShortPositionQuantity: 900_000,
  changePreviousNumber: 100_000,
  changePercent: 11.11
})] } = {}) {
  return {
    async shortInterest({ settlementDate }) {
      if (settlementDate === PRIOR_SETTLEMENT) {
        return { bytes: cycle(prior), name: `${settlementDate}.json` };
      }
      return { bytes: cycle(current), name: `${settlementDate}.json` };
    }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  const at = AT;
  for (const [cik, ticker] of [
    ["0001067983", "BRK-B"],
    ["0000093751", "BRK-C"],
    ["0000000001", "OTHER"]
  ]) {
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES(?, ?, ?, 'NYSE', 'committed', ?, ?)`).run(cik, ticker, ticker, at, at);
  }
  for (const ticker of ["BRK-B", "BRK-C", "OTHER"]) addIssuer(db, ticker, 20_000_000);
  return db;
}

function addIssuer(db, ticker, float) {
  db.prepare(`INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares,
    avg_volume, price, price_5d_ago, description)
    VALUES(?, ?, 'Financials', 'Insurance', '', 1, ?, 0, 100, 100, 'test')`).run(ticker, ticker, float);
}

async function storeCycle(db, transport, rawDir, { settlement = SETTLEMENT, publication = PUBLICATION } = {}) {
  return intakeCandidate({
    db,
    source: finraSource,
    transport,
    at: `${publication}T12:00:00.000Z`,
    rawDir,
    refetchKnown: true
  }, {
    source_id: "finra-short",
    external_id: settlement,
    subject: "publication",
    form: "SHORT-INTEREST",
    settlement_date: settlement,
    publication_date: publication,
    accepted_at: `${publication}T12:00:00.000Z`
  });
}

function withDb(fn) {
  const db = liveDb();
  const dir = mkdtempSync(join(tmpdir(), "farout-short-"));
  return Promise.resolve(fn(db, dir)).finally(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

/** Seed the default prior BRKB position, store one current cycle, and return its signals. */
async function signalsFor(db, dir, rows, { floats = {}, prior } = {}) {
  for (const [ticker, float] of Object.entries(floats)) {
    db.prepare("UPDATE issuers SET float_shares = ? WHERE ticker = ?").run(float, ticker);
  }
  const transport = fakeTransport({ current: rows, prior: prior ?? [row({
    symbolCode: "BRKB",
    settlementDate: PRIOR_SETTLEMENT,
    currentShortPositionQuantity: 1_000_000,
    previousShortPositionQuantity: 900_000,
    changePreviousNumber: 100_000,
    changePercent: 11.11
  })] });
  await storeCycle(db, transport, dir, { settlement: PRIOR_SETTLEMENT, publication: PRIOR_PUBLICATION });
  const result = await storeCycle(db, transport, dir);
  return { result, signals: db.prepare("SELECT * FROM signals ORDER BY id").all() };
}

test("a flattened class share maps to the one universe CIK and emits against the prior cycle", async () => {
  await withDb(async (db, dir) => {
    const priorRows = [
      row({
        symbolCode: "BRKB", settlementDate: PRIOR_SETTLEMENT, currentShortPositionQuantity: 1_000_000,
        previousShortPositionQuantity: 900_000, changePreviousNumber: 100_000, changePercent: 11.11
      }),
      row({
        symbolCode: "BRKC", settlementDate: PRIOR_SETTLEMENT, currentShortPositionQuantity: 400_000,
        previousShortPositionQuantity: 360_000, changePreviousNumber: 40_000, changePercent: 11.11
      })
    ];
    const currentRows = [
      row(),
      row({ symbolCode: "BRKC", currentShortPositionQuantity: 600_000, changePreviousNumber: 200_000, changePercent: 50 }),
      // Not in the universe: the flattened form of BRK.B must not make it a prefix match.
      row({ symbolCode: "BRK", currentShortPositionQuantity: 9_000_000, changePercent: 90 })
    ];
    const transport = fakeTransport({ current: currentRows, prior: priorRows });
    const prior = await storeCycle(db, transport, dir, {
      settlement: PRIOR_SETTLEMENT, publication: PRIOR_PUBLICATION
    });
    assert.equal(prior.outcome, "parsed");

    const result = await storeCycle(db, transport, dir);
    assert.equal(result.outcome, "parsed");
    assert.deepEqual(result.row_keys, [`${SETTLEMENT}|BRKB`, `${SETTLEMENT}|BRKC`]);

    const signals = db.prepare("SELECT * FROM signals ORDER BY id").all();
    assert.deepEqual(signals.map((signal) => signal.ticker).sort(), ["BRK-B", "BRK-C"]);
    const signal = getSignal(db, signals[0].id);
    assert.equal(signal.ticker, "BRK-B", "BRKB is BRK-B, not the BRK prefix");
    assert.equal(signal.actor_id, null);
    assert.equal(signal.lens, "positioning");
    assert.equal(signal.kind, "short_interest_surge");
    assert.equal(signal.direction, "bullish");
    assert.equal(signal.ratio, 1.5);
    assert.equal(signal.informed_at, SETTLEMENT);
    assert.equal(signal.observed_at, `${PUBLICATION}T12:00:00.000Z`);
    assert.equal(signal.publication_date, PUBLICATION);
    assert.equal(signal.settlement_date, SETTLEMENT);
    assert.equal(signal.source_id, "finra-short");
    assert.equal(signal.strength_model, "ratio_tiers");
    assert.deepEqual(JSON.parse(signal.ratio_tiers), [1.5, 2, 3, 4]);

    const raw = readFileSync(db.prepare("SELECT raw_path FROM filings_inbox WHERE accession = ?").get(SETTLEMENT).raw_path, "utf8");
    assert.ok(raw.includes("BRKB"), "the raw cycle is retained for the next comparison");
  });
});

test("the 20% change floor is hard: 19.99% is quiet and 20% fires", async () => {
  await withDb(async (db, dir) => {
    const quiet = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_199_900, changePreviousNumber: 199_900, changePercent: 19.99
    })]);
    assert.deepEqual(quiet.signals, []);

    const fired = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_200_000, changePreviousNumber: 200_000, changePercent: 20
    })]);
    assert.equal(fired.signals.length, 1);
    assert.equal(fired.signals[0].ratio, 1);
  });
});

test("the 0.5% float floor is a gate, and an unknown float is named rather than invented", async () => {
  await withDb(async (db, dir) => {
    // 200,000 shares on a 20,000,000 float is 1%; halve the float denominator to 60M and it fails.
    const thin = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_200_000, changePreviousNumber: 200_000, changePercent: 20
    })], { floats: { "BRK-B": 60_000_000 } });
    assert.deepEqual(thin.signals, []);

    const thick = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_200_000, changePreviousNumber: 200_000, changePercent: 20
    })], { floats: { "BRK-B": 20_000_000 } });
    assert.equal(thick.signals.length, 1);
    assert.match(thick.signals[0].detail, /SEC shares-outstanding float proxy/,
      "a known denominator is named as the SEC proxy, not a true float");

    const unknown = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_200_000, changePreviousNumber: 200_000, changePercent: 20
    })], { floats: { "BRK-B": 0 } });
    assert.equal(unknown.signals.length, 1);
    assert.match(unknown.signals[0].detail, /float unavailable/);
  });
});

test("days-to-cover 2 is the floor, and 999.99 with zero ADV is a stated sentinel", async () => {
  await withDb(async (db, dir) => {
    const thin = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_300_000, changePreviousNumber: 300_000, changePercent: 30,
      daysToCoverQuantity: 1.99
    })]);
    assert.deepEqual(thin.signals, []);

    const atFloor = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_300_000, changePreviousNumber: 300_000, changePercent: 30,
      daysToCoverQuantity: 2
    })]);
    assert.equal(atFloor.signals.length, 1);

    const noAdv = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_300_000, changePreviousNumber: 300_000, changePercent: 30,
      averageDailyVolumeQuantity: 0, daysToCoverQuantity: 999.99
    })]);
    assert.equal(noAdv.signals.length, 1);
    assert.equal(noAdv.signals[0].days_to_cover, 999.99, "the sentinel is kept, not clamped");
    assert.equal(noAdv.signals[0].days_to_cover_state, "sentinel");
    assert.match(noAdv.signals[0].detail, /days to cover N\/A \(999\.99 sentinel \/ zero ADV\)/);

    const zeroOnly = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 1_300_000, changePreviousNumber: 300_000, changePercent: 30,
      averageDailyVolumeQuantity: 0, daysToCoverQuantity: 0
    })]);
    assert.equal(zeroOnly.signals.length, 1, "zero ADV is its own no-cover state");
    assert.equal(zeroOnly.signals[0].days_to_cover_state, "no_adv", "zero ADV is stored as its own state");
    assert.match(zeroOnly.signals[0].detail, /zero ADV/);
  });
});

test("a negative change is a drop, and the ratio is the absolute multiple", async () => {
  await withDb(async (db, dir) => {
    const { signals } = await signalsFor(db, dir, [row({
      currentShortPositionQuantity: 600_000, changePreviousNumber: -400_000, changePercent: -40
    })]);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].kind, "short_interest_drop");
    assert.equal(signals[0].direction, "bearish");
    assert.equal(signals[0].ratio, 2);
    assert.equal(signals[0].strength, 3, "a 2x ratio climbs the descriptor tiers");
  });
});

test("non-universe symbols and a cycle without a retained prior emit nothing", async () => {
  await withDb(async (db, dir) => {
    const { result, signals } = await signalsFor(db, dir, [
      row({ symbolCode: "NOPE", issueName: "Not In Universe", changePercent: 80 }),
      row({ symbolCode: "BRKB" })
    ]);
    assert.deepEqual(signals.map((signal) => signal.ticker), ["BRK-B"]);

    const db2 = liveDb();
    const dir2 = mkdtempSync(join(tmpdir(), "farout-short-noprior-"));
    try {
      const first = await storeCycle(db2, fakeTransport(), dir2);
      assert.equal(first.outcome, "parsed");
      assert.deepEqual(first.row_keys, []);
      assert.equal(db2.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
      const inbox = db2.prepare("SELECT note FROM filings_inbox").get();
      assert.match(inbox.note, /No prior cycle was retained/);
    } finally {
      db2.close();
      rmSync(dir2, { recursive: true, force: true });
    }
    assert.equal(result.row_keys.length, 1);
  });
});

test("a cycle rerun upserts the same accession and symbol, never a second row", async () => {
  await withDb(async (db, dir) => {
    const { signals } = await signalsFor(db, dir, [row()]);
    assert.equal(signals.length, 1);
    const key = signals[0].external_id;

    const again = await storeCycle(db, fakeTransport(), dir);
    assert.deepEqual(again.row_keys, [key]);
    const after = db.prepare("SELECT id, external_id FROM signals").all();
    assert.equal(after.length, 1, "the same signal key updated in place");
    assert.equal(after[0].id, signals[0].id);
  });
});

test("a CSV cycle is a working fallback, including a quoted issue name", async () => {
  await withDb(async (db, dir) => {
    const header = "symbolCode,issueName,settlementDate,currentShortPositionQuantity,previousShortPositionQuantity,"
      + "changePreviousNumber,changePercent,averageDailyVolumeQuantity,daysToCoverQuantity";
    const csv = (settlement, symbol, current, previous, change, pct) => [
      header,
      `${symbol},"Berkshire, Hathaway Inc.",${settlement},${current},${previous},${change},${pct},500000,5`
    ].join("\n");
    const transport = {
      async shortInterest({ settlementDate }) {
        const body = settlementDate === PRIOR_SETTLEMENT
          ? csv(PRIOR_SETTLEMENT, "BRKB", 1_000_000, 900_000, 100_000, 11.11)
          : csv(SETTLEMENT, "BRKB", 1_300_000, 1_000_000, 300_000, 30);
        return { bytes: Buffer.from(body, "utf8"), name: `${settlementDate}.csv` };
      }
    };
    await storeCycle(db, transport, dir, { settlement: PRIOR_SETTLEMENT, publication: PRIOR_PUBLICATION });
    const result = await storeCycle(db, transport, dir);
    assert.equal(result.outcome, "parsed");
    const signal = getSignal(db, db.prepare("SELECT id FROM signals").get().id);
    assert.equal(signal.ticker, "BRK-B");
    assert.equal(signal.ratio, 1.5);
    assert.match(signal.detail, /Berkshire, Hathaway/);
  });
});

test("scoring ages the print from publication, not from settlement", async () => {
  await withDb(async (db, dir) => {
    const { signals } = await signalsFor(db, dir, [row()]);
    const signal = getSignal(db, signals[0].id);
    const now = new Date(Date.parse(`${PUBLICATION}T12:00:00.000Z`) + 6 * 86_400_000);
    const scored = scoreSignal(signal, null, now, 100, { version: LIVE_METHODOLOGY_VERSION });
    assert.equal(scored.ageDays, 6);
    assert.equal(scored.lagDays, 9.5, "settlement is nine and a half days behind publication");
  });
});

test("the prior retained cycle is the denominator, not the row's previous field", async () => {
  await withDb(async (db, dir) => {
    const { signals } = await signalsFor(db, dir, [row({ previousShortPositionQuantity: 111_111 })]);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].ratio, 1.5);
    assert.match(signals[0].detail, /from 1,000,000 to 1,300,000/);
  });
});

test("a missing prior raw file is stated and emits nothing, without failing the cycle", async () => {
  await withDb(async (db, dir) => {
    await signalsFor(db, dir, [row()]);
    db.prepare("UPDATE filings_inbox SET raw_path = 'missing.json' WHERE accession = ?").run(PRIOR_SETTLEMENT);
    const result = await storeCycle(db, fakeTransport(), dir);
    assert.equal(result.outcome, "parsed");
    assert.deepEqual(result.row_keys, []);
    assert.match(db.prepare("SELECT note FROM filings_inbox WHERE accession = ?").get(SETTLEMENT).note,
      /could not be read/);
  });
});

test("the split and revision flags are carried, and positions are left as reported", async () => {
  await withDb(async (db, dir) => {
    const { signals } = await signalsFor(db, dir, [row({ stockSplitFlag: "S", revisionFlag: "R" })]);
    assert.equal(signals.length, 1);
    const excerpt = JSON.parse(signals[0].excerpt);
    assert.equal(excerpt.stock_split, true);
    assert.equal(excerpt.revision, true);
    assert.equal(excerpt.current_short, 1_300_000, "a split flag never divides the reported position");
  });
});

test("a duplicated symbol row is stored once", async () => {
  await withDb(async (db, dir) => {
    const { result, signals } = await signalsFor(db, dir, [
      row(),
      row({ currentShortPositionQuantity: 1_400_000, changePercent: 40 })
    ]);
    assert.deepEqual(result.row_keys, [`${SETTLEMENT}|BRKB`]);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].ratio, 1.5, "the first row for a symbol wins");
  });
});
