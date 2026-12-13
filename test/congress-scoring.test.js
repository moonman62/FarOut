// Congressional scoring is descriptor-driven. The band midpoint drives strength through the value
// tiers and clamps below filing-exact certainty; committee fit is the only route into AIX; a
// spouse or dependent row discounts posterior alpha; lateness is read from the statutory dates.
// No test may need a source-id branch.

import { test } from "node:test";
import assert from "node:assert/strict";
import "../src/sources/index.js";
import { validateDescriptor } from "../src/sources/contract.js";
import {
  committeeFitFor, deriveStrength, kindParams, scoreIssuer, scoreSignal, statutoryDueDate, timelinessOf
} from "../src/scoring.js";
import {
  HOUSE_BAND_TIERS, LIVE_METHODOLOGY_VERSION, METHODOLOGY_VERSION, committeesForSector
} from "../src/config.js";

const NOW = new Date("2026-12-13T00:00:00Z");
const VERSION = LIVE_METHODOLOGY_VERSION;

const descriptor = (over = {}) => ({
  id: "house-ptr",
  lens: "insiders",
  provenance_floor: 0.75,
  lag_kind: "disclosure",
  eligibility_rule: "committee_fit",
  reliability_discount: 0.35,
  expected_move: 0.04,
  cadence: "daily",
  kinds: ["committee_adjacent_buy", "committee_adjacent_sell", "late_disclosure"],
  strength_model: "band_midpoint",
  half_life: 14,
  relationship_discount: 0.8,
  band_cap: 4,
  band_unknown: 3,
  band_tiers: HOUSE_BAND_TIERS,
  ...over
});

const actor = (over = {}) => ({
  id: "a", role: "Representative", status: "resolved", committees: ["FS00"], ...over
});

const signal = (over = {}) => ({
  id: 1, ticker: "TEST", actor_id: "a", lens: "insiders", kind: "committee_adjacent_buy",
  direction: "bullish", strength: 3, informed_at: "2026-12-08", notification_date: "2026-12-08",
  observed_at: "2026-12-10T00:00:00Z", provenance_quality: 0.75, crowding: 0.1,
  price_at_disclosure: 100, price_usd: 100, amount_low: 50_001, amount_high: 100_000,
  source: "live", plan_flag: 0, accession: "A-1", row_key: "A-1|0", source_id: "house-ptr",
  strength_model: "band_midpoint", half_life_days: 14, relationship_discount: 0.8,
  band_cap: 4, band_unknown: 3, band_tiers: JSON.stringify(HOUSE_BAND_TIERS),
  expected_move: 0.04, eligibility_rule: "committee_fit", committee_fit: 1,
  relationship: "self", timeliness: "on_time", ...over
});

const opts = (over = {}) => ({ version: VERSION, sector: "Financials", ...over });

/* ---------------------------------------------------------------- descriptor */

test("a congressional descriptor declares the scoring shape and freezes its band payload", () => {
  const validated = validateDescriptor(descriptor());
  assert.equal(validated.strength_model, "band_midpoint");
  assert.equal(validated.half_life, 14);
  assert.equal(validated.relationship_discount, 0.8);
  assert.equal(validated.band_cap, 4);
  assert.deepEqual(validated.band_tiers, HOUSE_BAND_TIERS);
  assert.ok(Object.isFrozen(validated.band_tiers), "the band tiers are frozen");
  assert.ok(Object.isFrozen(validated), "the descriptor is frozen");
});

test("the scoring shape fields are required and strictly validated", () => {
  for (const field of ["strength_model", "half_life", "relationship_discount"]) {
    const missing = descriptor();
    delete missing[field];
    assert.throws(() => validateDescriptor(missing), new RegExp(field), `${field} is required`);
  }
  assert.throws(() => validateDescriptor(descriptor({ strength_model: "vibes" })), /strength_model/);
  assert.throws(() => validateDescriptor(descriptor({ half_life: 0 })), /half_life/);
  assert.throws(() => validateDescriptor(descriptor({ relationship_discount: 1.5 })), /relationship_discount/);

  for (const field of ["band_cap", "band_unknown", "band_tiers"]) {
    const missing = descriptor();
    delete missing[field];
    assert.throws(() => validateDescriptor(missing), new RegExp(field), `${field} is required for the band model`);
  }
  assert.throws(() => validateDescriptor(descriptor({ band_cap: 6 })), /band_cap/);
  assert.throws(() => validateDescriptor(descriptor({ band_unknown: 0 })), /band_unknown/);
  assert.throws(() => validateDescriptor(descriptor({ band_tiers: [] })), /band_tiers/);
  assert.throws(() => validateDescriptor(descriptor({ band_tiers: [50_000, 20_000] })), /band_tiers/);
});

/* ------------------------------------------------------------- committee fit */

test("committee fit joins the official assignments to the sector's jurisdictions", () => {
  assert.equal(committeeFitFor(actor(), "Financials"), true);
  assert.equal(committeeFitFor(actor({ committees: "EC00" }), "Information technology"), true);
  assert.equal(committeeFitFor(actor({ committees: ["AG00"] }), "Consumer staples"), true);
  assert.equal(committeeFitFor(actor({ committees: ["AP00"] }), "Financials"), false);
  assert.ok(committeesForSector("Financials").includes("FS00"));
  assert.ok(committeesForSector("Information technology").includes("EC00"));
  assert.deepEqual(committeesForSector("Unmapped sector"), []);
});

test("an unresolved actor is never a fit, whatever committees it carries", () => {
  assert.equal(committeeFitFor(actor({ status: "unresolved" }), "Financials"), false);
  const scored = scoreSignal(signal({ committee_fit: 1 }), actor({ status: "unresolved" }), NOW, 100, opts());
  assert.equal(scored.components.committee_fit, false);
  assert.equal(scored.inIndex, false);
});

/* ----------------------------------------------------------------- strength */

test("strength comes from the band midpoint through the value tiers and is capped at 4", () => {
  assert.equal(deriveStrength(signal({ amount_low: 1_001, amount_high: 15_000 }), { committeeFit: false }).strength, 1);
  assert.equal(deriveStrength(signal({ amount_low: 15_001, amount_high: 50_000 }), { committeeFit: false }).strength, 1);
  assert.equal(deriveStrength(signal({ amount_low: 50_001, amount_high: 100_000 }), { committeeFit: false }).strength, 2);
  assert.equal(deriveStrength(signal({ amount_low: 500_001, amount_high: 1_000_000 }), { committeeFit: false }).strength, 4);
  // The midpoint is $15M, above every tier: the coarse band still caps at 4.
  assert.equal(deriveStrength(signal({ amount_low: 5_000_001, amount_high: 25_000_000 }), { committeeFit: false }).strength, 4);
});

test("committee fit adds one tier and reaches 5 but never 6", () => {
  const low = deriveStrength(signal({ amount_low: 1_001, amount_high: 15_000 }), { committeeFit: true });
  assert.equal(low.fit_bonus, 1);
  assert.equal(low.strength, 2);

  const high = deriveStrength(signal({ amount_low: 5_000_001, amount_high: 25_000_000 }), { committeeFit: true });
  assert.equal(high.strength, 5);
});

test("an unknown band holds the descriptor's unknown base, not the bottom tier", () => {
  const derived = deriveStrength(signal({ amount_low: null, amount_high: null }), { committeeFit: false });
  assert.equal(derived.band_midpoint, null);
  assert.equal(derived.strength_base, 3);
  assert.equal(derived.strength, 3);
});

test("an exact amount is its own midpoint", () => {
  const derived = deriveStrength(signal({ amount_low: 15, amount_high: 15 }), { committeeFit: false });
  assert.equal(derived.band_midpoint, 15);
  assert.equal(derived.strength, 1);
});

/* ------------------------------------------------------- descriptor-driven */

test("the descriptor's half-life, not the source id, sets decay", () => {
  const fast = scoreSignal(signal({ half_life_days: 10 }), actor(), NOW, 100, opts());
  const slow = scoreSignal(signal({ half_life_days: 40 }), actor(), NOW, 100, opts());
  assert.ok(fast.recency < slow.recency);
  assert.equal(fast.components.half_life_days, 10);
  assert.equal(slow.components.half_life_days, 40);
});

test("a spouse or dependent row discounts posterior alpha; joint and self do not", () => {
  const proven = actor({ cohort_n: 20, cohort_hits: 20 });
  const self = scoreSignal(signal({ relationship: "self" }), proven, NOW, 100, opts());
  const joint = scoreSignal(signal({ relationship: "joint" }), proven, NOW, 100, opts());
  const spouse = scoreSignal(signal({ relationship: "spouse" }), proven, NOW, 100, opts());
  const dependent = scoreSignal(signal({ relationship: "dependent" }), proven, NOW, 100, opts());

  assert.equal(spouse.components.alpha, Number((self.components.alpha * 0.8).toFixed(6)));
  assert.equal(dependent.components.alpha, spouse.components.alpha);
  assert.equal(joint.components.alpha, self.components.alpha);
  assert.ok(spouse.weight < self.weight);
  assert.ok(spouse.reasons.some((r) => /spouse/.test(r) && /discount/.test(r)));
});

test("the descriptor's expected move and kind params drive the score, not a source branch", () => {
  const buy = kindParams("committee_adjacent_buy", VERSION, signal());
  assert.equal(buy.halfLife, 14);
  assert.equal(buy.expected, 0.04);

  // The late kind carries its own params, which beat the descriptor defaults.
  const late = kindParams("late_disclosure", VERSION, signal());
  assert.equal(late.halfLife, 14);
  assert.equal(late.expected, 0.03);

  const scored = scoreSignal(signal({ expected_move: 0.07 }), actor(), NOW, 100, opts());
  assert.equal(scored.components.expected_move, 0.07, "a kind with no table entry takes the descriptor");

  const unpriced = scoreSignal(
    signal({ price_usd: 0, price_at_disclosure: 0, price_fallback: 0 }),
    actor(), NOW, 0, opts()
  );
  assert.equal(unpriced.inIndex, false);
  assert.equal(unpriced.weight, 0);
});

/* --------------------------------------------------------------- timeliness */

test("the statutory due date is the earlier of 30 days after notification and 45 after the trade", () => {
  assert.equal(statutoryDueDate("2026-01-01", "2026-01-02"), "2026-02-01");
  assert.equal(statutoryDueDate("2026-01-01", "2026-01-20"), "2026-02-15");
});

test("a filing after the due date is late; beyond 45 days is a late disclosure", () => {
  const onTime = timelinessOf({
    informed_at: "2026-01-01", notification_date: "2026-01-01", observed_at: "2026-01-20T00:00:00Z"
  });
  assert.equal(onTime.late, false);
  assert.equal(onTime.beyond45, false);

  const late = timelinessOf({
    informed_at: "2026-01-01", notification_date: "2026-01-02", observed_at: "2026-02-02T00:00:00Z"
  });
  assert.equal(late.late, true);
  assert.equal(late.beyond45, false);
  assert.equal(late.due_date, "2026-02-01");

  const beyond = timelinessOf({
    informed_at: "2026-01-01", notification_date: "2026-01-02", observed_at: "2026-02-20T00:00:00Z"
  });
  assert.equal(beyond.late, true);
  assert.equal(beyond.beyond45, true);
});

test("the score reports lateness, the due date and the relationship", () => {
  const scored = scoreSignal(signal({
    informed_at: "2026-01-01", notification_date: "2026-01-02",
    observed_at: "2026-02-20T00:00:00Z", relationship: "spouse"
  }), actor(), new Date("2026-02-21T00:00:00Z"), 100, opts());

  assert.equal(scored.components.late, true);
  assert.equal(scored.components.late_disclosure, true);
  assert.equal(scored.components.due_date, "2026-02-01");
  assert.equal(scored.components.relationship, "spouse");
  assert.equal(scored.components.relationship_discount, 0.8);
  assert.ok(scored.reasons.some((r) => /late/i.test(r)));
});

/* ------------------------------------------------------------------ gates */

test("a non-fit row is in history and out of AIX", () => {
  const scored = scoreSignal(signal(), actor({ committees: ["AP00"] }), NOW, 100, opts());
  assert.equal(scored.components.committee_fit, false);
  assert.equal(scored.inIndex, false);
  assert.equal(scored.priced, true);
  assert.ok(scored.reasons.some((r) => /committee/i.test(r)));
});

test("a fit, priced, resolved row reaches AIX and reports its band and fit", () => {
  const scored = scoreSignal(signal(), actor(), NOW, 100, opts());
  assert.equal(scored.components.committee_fit, true);
  assert.equal(scored.inIndex, true);
  assert.ok(scored.weight > 0);
  assert.equal(scored.components.band_midpoint, 75_000.5);
  assert.ok(scored.components.reasons.some((r) => /committee fit/i.test(r)));
  assert.ok(scored.components.reasons.some((r) => /band/.test(r)));
});

test("a zero-price signal and an unresolved filer both stay out of AIX", () => {
  const zero = scoreSignal(signal({ price_usd: 0, price_at_disclosure: 0 }), actor(), NOW, 0, opts());
  assert.equal(zero.inIndex, false);

  const unresolved = scoreSignal(signal(), actor({ status: "unresolved" }), NOW, 100, opts());
  assert.equal(unresolved.inIndex, false);
});

test("a priced non-fit row is held by committee fit, not called unpriced", () => {
  const scored = scoreSignal(signal(), actor({ committees: ["AP00"] }), NOW, 100, opts());
  assert.equal(scored.priced, true);
  assert.equal(scored.components.priced, true, "the price is usable");
  assert.equal(scored.components.committee_fit, false);
  assert.equal(scored.components.in_index, false);
  assert.equal(scored.components.eligible_by_rule, false);
  assert.ok(scored.reasons.some((r) => /committee fit/i.test(r)));
  assert.ok(!scored.reasons.some((r) => /unpriced/i.test(r)), "a non-fit row is not unpriced");
});

test("an unpriced fit row says unpriced, not non-fit", () => {
  const scored = scoreSignal(
    signal({ price_usd: 0, price_at_disclosure: 0 }), actor(), NOW, 0, opts()
  );
  assert.equal(scored.components.priced, false);
  assert.equal(scored.components.committee_fit, true);
  assert.equal(scored.components.in_index, false);
  assert.ok(scored.reasons.some((r) => /unpriced/i.test(r)));
  assert.ok(!scored.reasons.some((r) => /no committee fit/i.test(r)));
});

test("an unresolved priced fit row is held by identity, named as such", () => {
  const scored = scoreSignal(signal(), actor({ status: "unresolved" }), NOW, 100, opts());
  assert.equal(scored.components.priced, true);
  assert.equal(scored.components.committee_fit, false);
  assert.equal(scored.components.identity_resolved, false);
  assert.equal(scored.components.in_index, false);
  assert.ok(scored.reasons.some((r) => /unresolved/i.test(r)));
  assert.ok(!scored.reasons.some((r) => /unpriced/i.test(r)));
});

test("issuer counts separate unpriced from non-fit", () => {
  const pricedFit = signal({ id: 1, accession: "A-1", row_key: "A-1|0", amount_low: 50_001, amount_high: 100_000 });
  const pricedNonFit = signal({
    id: 2, accession: "A-2", row_key: "A-2|0", amount_low: 15_001, amount_high: 50_000
  });
  const unpricedFit = signal({
    id: 3, accession: "A-3", row_key: "A-3|0", price_usd: 0, price_at_disclosure: 0, amount_low: 15_001, amount_high: 50_000
  });
  const actors = new Map([
    ["a", actor()],
    ["nonfit", actor({ id: "nonfit", committees: ["AP00"] })]
  ]);
  const scored = scoreIssuer(
    { ticker: "TEST", name: "Test", sector: "Financials" },
    [pricedFit, { ...pricedNonFit, actor_id: "nonfit" }],
    NOW, 100, actors, opts()
  );
  assert.equal(scored.unpriced_count, 0);
  assert.equal(scored.non_fit_count, 1);
  assert.ok(scored.reasons.some((r) => /0 unpriced/.test(r)));
  assert.ok(scored.reasons.some((r) => /1 non-fit/.test(r)));

  const withUnpriced = scoreIssuer(
    { ticker: "TEST", name: "Test", sector: "Financials" },
    [pricedFit, { ...unpricedFit, actor_id: "a" }],
    NOW, 0, actors, opts()
  );
  assert.equal(withUnpriced.unpriced_count, 1);
  assert.equal(withUnpriced.non_fit_count, 0);
});

test("book eligibility is the explicit price, fit and identity conjunction, not the priced count", () => {
  const issuer = { ticker: "TEST", name: "Test", sector: "Financials" };
  const actors = new Map([
    ["fit", actor({ id: "fit" })],
    ["nonfit", actor({ id: "nonfit", committees: ["AP00"] })],
    ["unresolved", actor({ id: "unresolved", status: "unresolved" })]
  ]);
  const score = (over) => scoreIssuer(
    issuer,
    [{ ...signal({ id: 1, accession: "A-1", row_key: "A-1|0" }), ...over }],
    NOW, 100, actors, opts()
  );

  assert.equal(score({ actor_id: "fit" }).components.book_eligible, true);
  assert.equal(score({ actor_id: "nonfit" }).components.book_eligible, false,
    "a priced non-fit row is not bookable");
  assert.equal(score({ actor_id: "unresolved" }).components.book_eligible, false,
    "a priced unresolved row is not bookable");
  const unpriced = score({ actor_id: "fit", price_usd: 0, price_at_disclosure: 0 });
  assert.equal(unpriced.components.priced, false, "the row is visibly unpriced");
  assert.equal(unpriced.components.book_eligible, false);
});

test("aix-1 is untouched and the live version is aix-4", () => {
  assert.equal(METHODOLOGY_VERSION, "aix-1");
  assert.equal(VERSION, "aix-4");
  const legacy = scoreSignal(signal({ strength: 5 }), actor(), NOW, 100, { version: METHODOLOGY_VERSION });
  assert.equal(legacy.components.strength, 5);
  assert.equal(legacy.methodology_version, METHODOLOGY_VERSION);
});
