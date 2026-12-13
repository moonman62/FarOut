// AIX-4 is the positioning bump. The options kinds are not in the live kind table on purpose: the
// source descriptor supplies an 8-day half-life and a 7% expected move, so no source id reaches
// the scorer. Demo stays on aix-1.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { LIVE_METHODOLOGY_VERSION, METHODOLOGY_VERSION } from "../src/config.js";
import { kindParams } from "../src/scoring.js";

const descriptorFields = {
  half_life_days: 8,
  expected_move: 0.07,
  strength_model: "ratio_tiers"
};

test("the live methodology is aix-4 and demo keeps aix-1", () => {
  assert.equal(LIVE_METHODOLOGY_VERSION, "aix-4");
  assert.equal(METHODOLOGY_VERSION, "aix-1");
  const db = openDb(":memory:", { mode: "live" });
  try {
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'methodology_version'").get().value, "aix-4");
  } finally {
    db.close();
  }
});

test("an options kind takes its half-life and expected move from the descriptor", () => {
  const params = kindParams("unusual_call_volume", LIVE_METHODOLOGY_VERSION, descriptorFields);
  assert.equal(params.halfLife, 8);
  assert.equal(params.expected, 0.07);

  const put = kindParams("unusual_put_volume", LIVE_METHODOLOGY_VERSION, descriptorFields);
  assert.equal(put.halfLife, 8);
  assert.equal(put.expected, 0.07);
});
