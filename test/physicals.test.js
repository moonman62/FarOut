// Every threshold is strict: exactly at the line does not fire, one unit past it does.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  coverSignal, drainSignal, insideDeliveryWindow, queueBuildSignal, registeredCover, unstoppedSignal, withdrawalSignal
} from "../src/physicals.js";

test("registered cover needs paper interest, and says unavailable without it", () => {
  assert.deepEqual(registeredCover(30, 10), { days: 3, state: "reported" });
  assert.deepEqual(registeredCover(30, 0), { days: null, state: "unavailable" });
  assert.deepEqual(registeredCover(30, null), { days: null, state: "unavailable" });
  assert.deepEqual(registeredCover(30, Number.NaN), { days: null, state: "unavailable" });
});

test("cover below three days fires and the multiple carries the tier", () => {
  assert.equal(coverSignal({ registered: 30, openInterest: 10 }), null, "3.0 days is not under the floor");
  const fired = coverSignal({ registered: 29, openInterest: 10 });
  assert.equal(fired.kind, "registered_cover_low");
  assert.ok(fired.ratio > 1);
  assert.equal(coverSignal({ registered: 30, openInterest: null }), null);
});

test("the drain leg compares with the prior row and needs the full share", () => {
  assert.equal(drainSignal(71, { registered: 100 }), null, "29% is short");
  const fired = drainSignal(69, { registered: 100 });
  assert.equal(fired.kind, "registered_cover_low");
  assert.equal(fired.ratio.toFixed(4), (0.31 / 0.3).toFixed(4));
  assert.equal(drainSignal(69, null), null, "no comparison row, no signal");
  assert.equal(drainSignal(50, { registered: 0 }), null);
});

test("a withdrawal at exactly the share does not fire, one past it does", () => {
  assert.equal(withdrawalSignal({ registered: 100, withdrawn: 20 }), null);
  const fired = withdrawalSignal({ registered: 100, withdrawn: 21 });
  assert.equal(fired.kind, "registered_withdrawal_surge");
  assert.equal(withdrawalSignal({ registered: 0, withdrawn: 5 }), null);
});

test("unstopped notices are measured against the day's notices", () => {
  assert.equal(unstoppedSignal({ notices: 10, stopped: 5 }), null, "50% is not over the share");
  const fired = unstoppedSignal({ notices: 10, stopped: 4 });
  assert.equal(fired.kind, "notice_unstopped");
  assert.equal(fired.unmatched, 6);
  assert.equal(unstoppedSignal({ notices: 0, stopped: 0 }), null);
});

test("queue building needs paper interest and a full share of it", () => {
  assert.equal(queueBuildSignal({ notices: 200, openInterest: 10000 }), null, "2% is the line");
  assert.equal(queueBuildSignal({ notices: 201, openInterest: 10000 }).kind, "notice_queue_build");
  assert.equal(queueBuildSignal({ notices: 201, openInterest: null }), null);
});

test("the delivery window opens thirty days out and stays open through the month", () => {
  assert.equal(insideDeliveryWindow("2026-11-30", "2026-11-30"), true, "the notice day itself counts");
  assert.equal(insideDeliveryWindow("2026-11-01", "2026-12-01"), true, "30 days out");
  assert.equal(insideDeliveryWindow("2026-10-31", "2026-12-01"), false, "31 days out");
  assert.equal(insideDeliveryWindow("2026-12-02", "2026-12-01"), true, "the delivery month stays open");
  assert.equal(insideDeliveryWindow("2026-12-30", "2026-12-01"), true, "later in the delivery month still counts");
  assert.equal(insideDeliveryWindow("2026-11-30", null), false, "no first notice day, no window");
});
