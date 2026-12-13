// AIX-4 is the positioning bump. The options kinds are not in the live kind table on purpose: the
// source descriptor supplies an 8-day half-life and a 7% expected move, so no source id reaches
// the scorer. Demo stays on aix-1.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { FINRA_RATIO_TIERS, KINDS, LIVE_METHODOLOGY_VERSION, METHODOLOGY_VERSION } from "../src/config.js";
import { deriveStrength, kindParams } from "../src/scoring.js";
import { descriptor as occDescriptor } from "../src/sources/occ.js";
import { descriptor as finraDescriptor } from "../src/sources/finra.js";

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

test("the demo kind table agrees with both positioning descriptors", () => {
  for (const kind of occDescriptor.kinds) {
    assert.equal(KINDS[kind].halfLife, occDescriptor.half_life, `${kind} demo half-life`);
    assert.equal(KINDS[kind].expected, occDescriptor.expected_move, `${kind} demo expected move`);
  }
  for (const kind of finraDescriptor.kinds) {
    assert.equal(KINDS[kind].halfLife, finraDescriptor.half_life, `${kind} demo half-life`);
    assert.equal(KINDS[kind].expected, finraDescriptor.expected_move, `${kind} demo expected move`);
  }
});

test("a ratio row with no stored tiers falls back to its own source's edges", () => {
  const finra = deriveStrength({ kind: "short_interest_surge", ratio: 2, strength_model: "ratio_tiers" });
  assert.deepEqual(finra.ratio_tiers, FINRA_RATIO_TIERS);
  assert.deepEqual(finra.ratio_tiers, finraDescriptor.ratio_tiers);
  const occ = deriveStrength({ kind: "unusual_call_volume", ratio: 4, strength_model: "ratio_tiers" });
  assert.deepEqual(occ.ratio_tiers, occDescriptor.ratio_tiers);
});
