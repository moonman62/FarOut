import { test } from "node:test";
import assert from "node:assert/strict";
import { etDate, marketClosedReason } from "../src/market-calendar.js";

const at = (iso) => new Date(iso);

test("an ordinary Thursday afternoon in New York is a trading day", () => {
  assert.equal(etDate(at("2026-12-10T21:00:00Z")), "2026-12-10");
  assert.equal(marketClosedReason(at("2026-12-10T21:00:00Z")), null);
});

test("weekends are closed and say so", () => {
  assert.deepEqual(marketClosedReason(at("2026-12-12T15:00:00Z")), { code: "weekend", message: "Weekend." });
  assert.deepEqual(marketClosedReason(at("2026-12-13T15:00:00Z")), { code: "weekend", message: "Weekend." });
});

test("fixed-date holidays are observed on the adjacent weekday", () => {
  assert.equal(marketClosedReason(at("2026-12-25T15:00:00Z")).code, "holiday");
  assert.match(marketClosedReason(at("2026-12-25T15:00:00Z")).message, /Christmas/);
  // Christmas Day 2027 falls on a Saturday, so the market closes on Friday the 24th.
  assert.equal(marketClosedReason(at("2027-12-24T15:00:00Z")).code, "holiday");
  assert.equal(marketClosedReason(at("2027-12-23T15:00:00Z")), null);
  assert.equal(marketClosedReason(at("2027-07-05T15:00:00Z")).code, "holiday", "Independence Day observed");
});

test("moving holidays are computed, not tabled", () => {
  assert.match(marketClosedReason(at("2026-11-26T15:00:00Z")).message, /Thanksgiving/);
  assert.match(marketClosedReason(at("2027-03-26T15:00:00Z")).message, /Good Friday/);
  assert.match(marketClosedReason(at("2027-01-18T15:00:00Z")).message, /Martin Luther King/);
  assert.match(marketClosedReason(at("2027-05-31T15:00:00Z")).message, /Memorial/);
});

test("the calendar is evaluated in New York, not UTC", () => {
  // 2026-12-11T01:00Z is still Thursday 20:00 in New York, so the date is the 10th.
  assert.equal(etDate(at("2026-12-11T01:00:00Z")), "2026-12-10");
  assert.equal(marketClosedReason(at("2026-12-11T01:00:00Z")), null);
});
