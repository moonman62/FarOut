// The ledger's arithmetic, before any database exists. Expected values are worked examples from
// ADR-0006, not recomputations of the implementation: equal weight, 15 bps round trip, direction
// sign on the issuer leg only, excess against the benchmark.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bookNotional,
  excessReturn,
  hit,
  informationCoefficient,
  isEligible,
  maxDrawdown,
  mean,
  median,
  netReturn,
  pickBook,
  signedReturn
} from "../src/ledger.js";

const rank = (ticker, aix, direction, { priced = true, bookEligible = true } = {}) => ({
  ticker, aix, direction, components: { priced, book_eligible: bookEligible }
});

test("eligibility needs the side's direction, the AIX floor and the explicit book gate", () => {
  assert.equal(isEligible(rank("AAA", 58, "bullish"), "long"), true);
  assert.equal(isEligible(rank("AAA", 57, "bullish"), "long"), false);
  assert.equal(isEligible(rank("AAA", 90, "bearish"), "long"), false);
  assert.equal(isEligible(rank("AAA", 90, "bearish"), "short"), true);
  assert.equal(isEligible(rank("AAA", 90, "bullish", { bookEligible: false }), "long"), false,
    "a priced but non-fit name never enters a book");
  assert.equal(isEligible({
    ticker: "AAA", aix: 90, direction: "bullish", components: { priced: true }
  }, "long"), false, "a legacy priced-only rank is not enough");
});

test("a book is the ten strongest eligible names, equal weight", () => {
  const ranked = [];
  for (let i = 0; i < 12; i++) ranked.push(rank(`B${String(i).padStart(2, "0")}`, 90 - i, "bullish"));
  ranked.push(rank("LOW", 58, "bullish"));
  ranked.push(rank("BEAR", 99, "bearish"));
  ranked.push(rank("NOPRICE", 95, "bullish", { bookEligible: false }));

  const book = pickBook(ranked, "long");
  assert.equal(book.length, 10);
  assert.equal(book[0].ticker, "B00");
  assert.equal(book[9].ticker, "B09");
  assert.ok(!book.some((row) => row.ticker === "LOW" || row.ticker === "BEAR" || row.ticker === "NOPRICE"));
  assert.equal(bookNotional(100_000, book.length), 10_000, "equal weight, no compounding");

  const shortBook = pickBook(ranked, "short");
  assert.deepEqual(shortBook.map((row) => row.ticker), ["BEAR"]);
});

test("a book takes fewer than ten names when fewer qualify", () => {
  const ranked = [rank("AAA", 70, "bullish"), rank("BBB", 59, "bullish"), rank("CCC", 40, "bullish")];
  assert.deepEqual(pickBook(ranked, "long").map((row) => row.ticker), ["AAA", "BBB"]);
  assert.deepEqual(pickBook([], "long"), []);
});

test("signed returns follow the position, and one 15 bps round trip is charged once", () => {
  assert.ok(Math.abs(signedReturn("bullish", 100, 110) - 0.1) < 1e-12);
  assert.ok(Math.abs(signedReturn("bearish", 100, 110) + 0.1) < 1e-12);
  assert.ok(Math.abs(signedReturn("neutral", 100, 90) + 0.1) < 1e-12);

  const shortWin = { direction: "bearish", entryClose: 100, exitClose: 90, costRate: 0.0015 };
  assert.ok(Math.abs(netReturn(shortWin) - 0.0985) < 1e-12, "0.10 gross minus exactly one 0.0015 round-trip charge");
  const longWin = { direction: "bullish", entryClose: 100, exitClose: 110, costRate: 0.0015 };
  assert.ok(Math.abs(netReturn(longWin) - 0.0985) < 1e-12);
  assert.equal(netReturn({ direction: "bullish", entryClose: null, exitClose: 110, costRate: 0.0015 }), null);
  assert.equal(netReturn({ direction: "bullish", entryClose: 0, exitClose: 110, costRate: 0.0015 }), null);
});

test("excess is the net return minus the benchmark, and a hit needs positive excess", () => {
  assert.ok(Math.abs(excessReturn(0.0985, 0.02) - 0.0785) < 1e-12);
  assert.equal(excessReturn(0.05, null), null);
  assert.equal(hit(0.0001), true);
  assert.equal(hit(0), false);
  assert.equal(hit(-0.02), false);
  assert.equal(hit(null), false);
});

test("the information coefficient is the rank correlation of AIX against forward excess", () => {
  const rising = [{ aix: 60, excess: -0.02 }, { aix: 70, excess: 0 }, { aix: 80, excess: 0.03 }, { aix: 90, excess: 0.05 }];
  assert.equal(informationCoefficient(rising), 1);
  const falling = [{ aix: 90, excess: -0.02 }, { aix: 70, excess: 0 }, { aix: 60, excess: 0.03 }];
  assert.ok(Math.abs(informationCoefficient(falling) + 1) < 1e-12);
  assert.equal(informationCoefficient([{ aix: 80, excess: 0.01 }]), null, "one pair has no rank spread");
  assert.equal(informationCoefficient([{ aix: 80, excess: 0.01 }, { aix: 80, excess: 0.02 }]), null, "no AIX spread");
});

test("drawdown is the deepest peak-to-trough fall of the paper equity curve", () => {
  assert.ok(Math.abs(maxDrawdown([100_000, 102_000, 99_000, 101_000, 97_000]) - 5_000 / 102_000) < 1e-12);
  assert.equal(maxDrawdown([100_000, 101_000, 102_000]), 0);
  assert.equal(maxDrawdown([]), 0);
  assert.equal(maxDrawdown([100_000]), 0);
});

test("mean and median report zero rather than NaN on an empty sample", () => {
  assert.equal(mean([]), 0);
  assert.equal(median([]), 0);
  assert.equal(mean([0.1, 0.3]), 0.2);
  assert.equal(median([0.1, 0.3, 0.2]), 0.2);
  assert.equal(median([0.1, 0.2, 0.9, 0.4]), 0.30000000000000004);
});
