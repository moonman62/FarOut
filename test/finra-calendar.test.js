// FINRA's cycle is a publication calendar, not a daily poll: settlement is the 15th and last
// business day, and the print is compiled on the seventh business day after settlement. A cycle
// becomes due only on its official publication day, and the result file itself must look like a
// cycle before the cursor may move.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cyclesInWindow, dueCycles, previousCycle, publicationDateFor, settlementDatesForMonth, validateCycleResult
} from "../src/finra.js";

const row = (over = {}) => ({
  symbolCode: "A",
  issueName: "Agilent Technologies Inc.",
  settlementDate: "2026-11-30",
  currentShortPositionQuantity: 4_605_029,
  previousShortPositionQuantity: 5_050_890,
  averageDailyVolumeQuantity: 2_318_514,
  daysToCoverQuantity: 1.99,
  ...over
});

const json = (rows = [row()]) => Buffer.from(JSON.stringify(rows), "utf8");

test("settlement dates are the 15th and the last business day, shifted to the prior business day", () => {
  assert.deepEqual(settlementDatesForMonth(2026, 11), ["2026-11-13", "2026-11-30"],
    "the 15th is a Sunday, so the mid-month settlement is Friday the 13th");
  assert.deepEqual(settlementDatesForMonth(2026, 12), ["2026-12-15", "2026-12-31"]);
  assert.deepEqual(settlementDatesForMonth(2026, 10), ["2026-10-15", "2026-10-30"],
    "the last business day before a Saturday month-end");
});

test("publication is the seventh business day after settlement, holidays skipped", () => {
  assert.equal(publicationDateFor("2026-11-30"), "2026-12-09");
  assert.equal(publicationDateFor("2026-12-15"), "2026-12-24");
  // Christmas 2026 is a Friday holiday: seven business days from the 18th is the 30th.
  assert.equal(publicationDateFor("2026-12-18"), "2026-12-30");
});

test("a backfill window is publication-inclusive and walks oldest first, crossing a year", () => {
  const cycles = cyclesInWindow({
    from: "2025-12-20T00:00:00.000Z", to: "2026-02-15T00:00:00.000Z"
  });
  assert.deepEqual(cycles.map((cycle) => cycle.settlement_date), ["2025-12-15", "2025-12-31", "2026-01-15", "2026-01-30"]);
  assert.deepEqual(cycles.map((cycle) => cycle.publication_date), ["2025-12-24", "2026-01-12", "2026-01-27", "2026-02-10"]);
});

test("the prior cycle is the immediately preceding print, even across a year boundary", () => {
  assert.equal(previousCycle("2026-01-15").settlement_date, "2025-12-31");
  assert.equal(previousCycle("2026-01-30").settlement_date, "2026-01-15");
  assert.equal(previousCycle("2026-01-01").settlement_date, "2025-12-31");
});

test("a cycle is due only on its publication day, never before", () => {
  assert.deepEqual(
    dueCycles("2026-12-08", null).map((cycle) => cycle.settlement_date),
    ["2026-11-13"],
    "the fresh cursor takes the latest due print, not the one published tomorrow"
  );
  assert.deepEqual(
    dueCycles("2026-12-09", null).map((cycle) => cycle.settlement_date),
    ["2026-11-30"]
  );
  assert.deepEqual(
    dueCycles("2026-12-10", "2026-11-30"),
    [],
    "a cursor already at the 11-30 print takes nothing"
  );
});

test("a missed cycle is caught up in publication order and a fresh cursor takes only the latest", () => {
  assert.deepEqual(
    dueCycles("2026-12-24", "2026-11-30").map((cycle) => cycle.settlement_date),
    ["2026-12-15"]
  );
  assert.deepEqual(
    dueCycles("2026-12-24", "2026-11-13").map((cycle) => cycle.settlement_date),
    ["2026-11-30", "2026-12-15"]
  );
  assert.deepEqual(
    dueCycles("2026-12-24", null).map((cycle) => cycle.settlement_date),
    ["2026-12-15"]
  );
});

test("an empty or malformed result is a throw, so the cursor cannot advance", () => {
  assert.throws(() => validateCycleResult(Buffer.alloc(0), { settlement_date: "2026-11-30" }), /empty/i);
  assert.throws(() => validateCycleResult(Buffer.from("  \n"), { settlement_date: "2026-11-30" }), /empty/i);
  assert.throws(() => validateCycleResult(Buffer.from("[]"), { settlement_date: "2026-11-30" }), /empty/i);
  assert.throws(() => validateCycleResult(Buffer.from("[{]"), { settlement_date: "2026-11-30" }), /JSON/i);
  assert.throws(() => validateCycleResult(json([row({ symbolCode: undefined })]), { settlement_date: "2026-11-30" }), /symbolCode/);
  assert.throws(
    () => validateCycleResult(json([row({ settlementDate: "2026-12-15" })]), { settlement_date: "2026-11-30" }),
    /settle/i
  );
  assert.throws(
    () => validateCycleResult(Buffer.from("symbolCode,issueName\nA,Agilent\n"), { settlement_date: "2026-11-30" }),
    /header/i
  );
  assert.throws(
    () => validateCycleResult(Buffer.from("symbolCode,issueName,settlementDate,currentShortPositionQuantity\nA,Agilent\n"), { settlement_date: "2026-11-30" }),
    /row/i
  );
});

test("a well-formed JSON cycle is counted, and a CSV cycle is accepted as a fallback", () => {
  assert.equal(validateCycleResult(json(), { settlement_date: "2026-11-30" }), 1);
  assert.equal(validateCycleResult(json([row(), row({ symbolCode: "AA" })]), { settlement_date: "2026-11-30" }), 2);
  const csv = Buffer.from(
    "symbolCode,issueName,settlementDate,currentShortPositionQuantity\nA,Agilent,2026-11-30,10\nAA,Alcoa,2026-11-30,20\n"
  );
  assert.equal(validateCycleResult(csv, { settlement_date: "2026-11-30" }), 2);
});
