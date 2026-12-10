// Trading-day arithmetic the ledger schedules on: next close after a signal, and the exact 5- and
// 20-day horizon closes. Weekends and exchange holidays are skipped, never filled.

import { test } from "node:test";
import assert from "node:assert/strict";
import { addTradingDays, isTradingDay, nextTradingDay } from "../src/market-calendar.js";

test("the next trading day skips a weekend", () => {
  // Friday 2026-12-11 -> Monday 2026-12-14.
  assert.equal(nextTradingDay("2026-12-11"), "2026-12-14");
  assert.equal(nextTradingDay("2026-12-12"), "2026-12-14");
});

test("the next trading day skips an exchange holiday", () => {
  // Thursday 2026-12-24 -> Monday 2026-12-28 (Christmas observed on Friday the 25th).
  assert.equal(nextTradingDay("2026-12-24"), "2026-12-28");
  // Thursday 2026-12-31 -> Monday 2027-01-04 (New Year's Day observed on the Friday).
  assert.equal(nextTradingDay("2026-12-31"), "2027-01-04");
});

test("a horizon counts exact trading days forward, not calendar days", () => {
  // Monday 2026-12-14 + 5 trading days, Christmas week skipped.
  assert.equal(addTradingDays("2026-12-14", 5), "2026-12-21");
  assert.equal(addTradingDays("2026-12-14", 20), "2027-01-13");
  assert.equal(addTradingDays("2026-12-14", 0), "2026-12-14");
});

test("trading days are weekdays that are not holidays", () => {
  assert.equal(isTradingDay("2026-12-14"), true);
  assert.equal(isTradingDay("2026-12-12"), false);
  assert.equal(isTradingDay("2026-12-25"), false);
});
