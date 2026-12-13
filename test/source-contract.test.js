// The source descriptor is the contract scoring reads. Registration validates every field loudly,
// and a descriptor drives provenance, reliability and eligibility without a source-id branch.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isEligible, registerEligibilityRule, registerSource, validateDescriptor, validateSource
} from "../src/sources/contract.js";
import { scoreSignal } from "../src/scoring.js";
import { LIVE_METHODOLOGY_VERSION } from "../src/config.js";

const descriptor = (over = {}) => ({
  id: "fake-source",
  lens: "insiders",
  provenance_floor: 0.9,
  lag_kind: "filing",
  eligibility_rule: "always",
  reliability_discount: 0.2,
  expected_move: 0.05,
  cadence: "manual",
  kinds: ["open_market_buy"],
  strength_model: "value_role",
  half_life: 21,
  relationship_discount: 1,
  ...over
});

const source = (over = {}) => ({
  descriptor: descriptor(),
  document: { kind: "text" },
  async discover() { return { polled: 0, subjects: [] }; },
  async fetch() { return { bytes: Buffer.from("row"), name: "row.txt", url: "https://example.test/row.txt" }; },
  parse() { return { ok: false, rejection: { code: "stub", message: "stub" } }; },
  store() { return { state: "rejected", rejection: { code: "stub", message: "stub" }, row_keys: [] }; },
  documentUrl(candidate) { return `https://example.test/${candidate.external_id}`; },
  actorKey(actor) { return `actor:${actor.name}`; },
  ...over
});

test("a complete descriptor is accepted, deduped and frozen", () => {
  const validated = validateDescriptor(descriptor({ kinds: ["open_market_buy", "open_market_buy"] }));
  assert.deepEqual(validated.kinds, ["open_market_buy"]);
  assert.ok(Object.isFrozen(validated));
});

test("every missing or malformed descriptor field fails loudly and names itself", () => {
  assert.throws(() => validateDescriptor(null), /descriptor object/i);
  for (const field of ["id", "lens", "provenance_floor", "lag_kind", "eligibility_rule", "reliability_discount", "expected_move", "cadence", "kinds", "strength_model", "half_life", "relationship_discount"]) {
    const missing = { ...descriptor() };
    delete missing[field];
    assert.throws(() => validateDescriptor(missing), new RegExp(field), `${field} is required`);
  }
  assert.throws(() => validateDescriptor(descriptor({ id: "Not An Id" })), /kebab-case/);
  assert.throws(() => validateDescriptor(descriptor({ lens: "house" })), /lens/);
  assert.throws(() => validateDescriptor(descriptor({ provenance_floor: 1.2 })), /0 to 1/);
  assert.throws(() => validateDescriptor(descriptor({ lag_kind: "weekly" })), /lag_kind/);
  assert.throws(() => validateDescriptor(descriptor({ eligibility_rule: "committee_fit" })), /registered rule/);
  assert.throws(() => validateDescriptor(descriptor({ reliability_discount: -1 })), /0 to 1/);
  assert.throws(() => validateDescriptor(descriptor({ expected_move: 0 })), /positive/);
  assert.throws(() => validateDescriptor(descriptor({ cadence: "hourly" })), /cadence/);
  assert.throws(() => validateDescriptor(descriptor({ kinds: [] })), /non-empty/);
  assert.throws(() => validateDescriptor(descriptor({ kinds: ["not_a_kind"] })), /unknown kind/);
  assert.throws(() => validateDescriptor(descriptor({ lens: "disclosures" })), /whose lens/);
  assert.throws(() => validateDescriptor(descriptor({ strength_model: "vibes" })), /strength_model/);
  assert.throws(() => validateDescriptor(descriptor({ half_life: -1 })), /half_life/);
  assert.throws(() => validateDescriptor(descriptor({ relationship_discount: 2 })), /relationship_discount/);
  // The band fields are required only for the band strength model, and validated strictly there.
  for (const field of ["band_cap", "band_unknown", "band_tiers"]) {
    assert.ok(!(field in descriptor()), `${field} is optional for the value model`);
    const partial = { band_cap: 4, band_unknown: 3, band_tiers: [50_000] };
    delete partial[field];
    assert.throws(
      () => validateDescriptor(descriptor({ strength_model: "band_midpoint", ...partial })),
      new RegExp(field),
      `${field} is required for the band model`
    );
  }
  assert.throws(
    () => validateDescriptor(descriptor({ strength_model: "band_midpoint", band_cap: 4, band_unknown: 3, band_tiers: [1, 1] })),
    /band_tiers/
  );
});

test("a source registered twice and an adapter missing a method both fail", () => {
  const unique = source({ descriptor: descriptor({ id: "unique-source" }) });
  registerSource(unique);
  assert.throws(() => registerSource({ ...unique, descriptor: descriptor({ id: "unique-source" }) }), /already registered/);
  const { parse, ...noParse } = source({ descriptor: descriptor({ id: "no-parse" }) });
  assert.throws(() => validateSource(noParse), /parse/);
  assert.throws(() => validateSource(source({ document: { kind: "spreadsheet" } })), /document.kind/);
});

test("the eligibility rule is looked up by name and a custom rule can be registered", () => {
  registerEligibilityRule("requires_flag", (signal) => signal.flagged === true);
  assert.equal(isEligible("requires_flag", { flagged: true }), true);
  assert.equal(isEligible("requires_flag", {}), false);
  assert.equal(isEligible("always", {}), true);
  assert.throws(() => isEligible("never_registered", {}), /Unknown eligibility rule/);
});

test("scoring reads the stored source properties: provenance floor and reliability discount", () => {
  const now = new Date("2026-12-10T22:00:00Z");
  const signal = {
    observed_at: "2026-12-09T22:00:00Z",
    informed_at: "2026-12-09T00:00:00Z",
    direction: "bullish",
    kind: "open_market_buy",
    strength: 3,
    provenance_quality: 0.5,
    crowding: 0.1,
    price_at_disclosure: 100,
    price_usd: 100,
    shares: 10,
    value_usd: 1000,
    source: "live",
    source_id: "fake-source"
  };
  const base = scoreSignal(signal, null, now, 100, { version: LIVE_METHODOLOGY_VERSION });
  const floored = scoreSignal({ ...signal, provenance_floor: 1 }, null, now, 100, { version: LIVE_METHODOLOGY_VERSION });
  assert.ok(floored.quality > base.quality, "the floor raises provenance quality");
  assert.ok(floored.weight > base.weight);

  const discounted = scoreSignal({ ...signal, reliability_discount: 0.5 }, null, now, 100, { version: LIVE_METHODOLOGY_VERSION });
  assert.ok(discounted.weight < base.weight, "the discount lowers reliability");
});

test("an eligibility rule reading a source property keeps a signal out of the index", () => {
  registerEligibilityRule("only_committee_fit", (signal) => signal.committee_fit === 1);
  const now = new Date("2026-12-10T22:00:00Z");
  const signal = {
    observed_at: "2026-12-09T22:00:00Z",
    informed_at: "2026-12-09T00:00:00Z",
    direction: "bullish",
    kind: "open_market_buy",
    strength: 3,
    provenance_quality: 1,
    crowding: 0.1,
    price_at_disclosure: 100,
    price_usd: 100,
    shares: 10,
    value_usd: 1000,
    source: "live",
    eligibility_rule: "only_committee_fit",
    committee_fit: 0
  };
  const out = scoreSignal(signal, null, now, 100, { version: LIVE_METHODOLOGY_VERSION });
  assert.equal(out.priced, true);
  assert.equal(out.inIndex, false);
  assert.equal(out.weight, 0);

  const fit = scoreSignal({ ...signal, committee_fit: 1 }, null, now, 100, { version: LIVE_METHODOLOGY_VERSION });
  assert.equal(fit.inIndex, true);
  assert.ok(fit.weight > 0);
});
