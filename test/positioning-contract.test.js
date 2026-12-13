// Positioning is a structural lens with no actor: the contract carries the threshold shape, the
// publication and settlement dates and the corroboration gate. These tests pin the contract only —
// no FINRA or OCC transport lives here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { KINDS, LIVE_METHODOLOGY_VERSION } from "../src/config.js";
import { deriveStrength, ledgerEligible, scoreIssuer } from "../src/scoring.js";
import { isBookEligible, isEligible, validateDescriptor } from "../src/sources/contract.js";

const descriptor = (over = {}) => ({
  id: "fake-positioning",
  lens: "positioning",
  provenance_floor: 0.7,
  lag_kind: "periodic",
  eligibility_rule: "corroborated_or_high",
  reliability_discount: 0.3,
  expected_move: 0.07,
  cadence: "weekly",
  kinds: ["unusual_put_volume"],
  strength_model: "ratio_tiers",
  half_life: 7,
  relationship_discount: 1,
  ratio_tiers: [4, 6, 8, 12],
  ...over
});

test("unusual put volume is a positioning kind with the OCC descriptor's decay and expected move", () => {
  const kind = KINDS.unusual_put_volume;
  assert.ok(kind, "the kind is catalogued");
  assert.equal(kind.lens, "positioning");
  assert.ok(kind.halfLife > 0 && kind.halfLife <= 10, "a short positioning half-life");
  assert.ok(kind.expected > 0);
  assert.deepEqual([kind.halfLife, kind.expected], [8, 0.07], "both options sides share the OCC descriptor");
  assert.equal(KINDS.unusual_call_volume.halfLife, kind.halfLife);
  assert.equal(KINDS.unusual_call_volume.expected, kind.expected);
  assert.equal(validateDescriptor(descriptor()).kinds[0], "unusual_put_volume");
});

test("the ratio model requires ascending positive tiers and freezes them", () => {
  const validated = validateDescriptor(descriptor({ ratio_tiers: [4, 6, 8, 12, 20] }));
  assert.deepEqual(validated.ratio_tiers, [4, 6, 8, 12, 20]);
  assert.ok(Object.isFrozen(validated.ratio_tiers));
  assert.ok(!("ratio_tiers" in validateDescriptor(descriptor({ strength_model: "value_role", ratio_tiers: undefined }))));

  assert.throws(() => validateDescriptor(descriptor({ strength_model: "ratio_tiers", ratio_tiers: undefined })), /ratio_tiers/);
  assert.throws(() => validateDescriptor(descriptor({ ratio_tiers: [] })), /ratio_tiers/);
  assert.throws(() => validateDescriptor(descriptor({ ratio_tiers: [4, 4] })), /ratio_tiers/);
  assert.throws(() => validateDescriptor(descriptor({ ratio_tiers: [6, 4] })), /ratio_tiers/);
  assert.throws(() => validateDescriptor(descriptor({ ratio_tiers: [0, 4] })), /ratio_tiers/);
});

test("a ratio at or above a tier edge takes that tier, clamped 1–5", () => {
  const signal = (ratio) => ({
    ratio,
    ratio_tiers: JSON.stringify([4, 6, 8, 12]),
    kind: "unusual_put_volume",
    strength_model: "ratio_tiers"
  });
  const cases = [[0.5, 1], [3.9, 1], [4, 2], [6, 3], [8, 4], [12, 5], [40, 5], [null, 3]];
  for (const [ratio, expected] of cases) {
    const derived = deriveStrength(signal(ratio), { version: LIVE_METHODOLOGY_VERSION });
    assert.equal(derived.strength, expected, `ratio ${ratio}`);
    assert.equal(derived.strength_model, "ratio_tiers");
  }
  // The descriptor's own tiers drive the mapping; there is no hard-coded source table.
  const own = deriveStrength({ ...signal(5), ratio_tiers: [2, 5] });
  assert.equal(own.strength, 3);
});

const NOW = new Date("2026-12-10T22:00:00Z");
const TICKER = { ticker: "TEST", name: "Test Co", sector: "Software" };

const structural = (over = {}) => ({
  id: 1, ticker: "TEST", actor_id: null, lens: "positioning", kind: "unusual_put_volume",
  direction: "bearish", strength: 3, informed_at: "2026-11-20", observed_at: "2026-11-20",
  publication_date: "2026-11-20", settlement_date: "2026-11-14", ratio: 4, days_to_cover: 5,
  provenance_quality: 0.7, crowding: 0.1, price_at_disclosure: 100, price_usd: 100, source: "live",
  strength_model: "ratio_tiers", ratio_tiers: JSON.stringify([4, 6, 8, 12]),
  eligibility_rule: "corroborated_or_high", half_life_days: 7, expected_move: 0.07,
  ...over
});

test("the corroboration rule is index-eligible alone but a book needs a second lens or AIX 72", () => {
  assert.equal(isEligible("corroborated_or_high", {}), true);
  assert.equal(isBookEligible("corroborated_or_high", {}), false);
  assert.equal(isBookEligible("corroborated_or_high", { corroborated: true }), true);
  assert.equal(isBookEligible("corroborated_or_high", { aix: 71 }), false);
  assert.equal(isBookEligible("corroborated_or_high", { aix: 72 }), true);
  assert.equal(isBookEligible("always", {}), true, "a rule without a gate inherits its index predicate");
});

test("a quiet lone structural print is in the index and in no book", () => {
  const lone = structural();
  const scored = scoreIssuer(TICKER, [lone], NOW, 100, new Map(), { version: LIVE_METHODOLOGY_VERSION });
  assert.equal(scored.direction, "bearish");
  assert.equal(scored.eligible_count, 1, "index eligibility is the rule, not the book gate");
  assert.ok(scored.aix < 72);
  assert.equal(scored.components.book_eligible, false);
  assert.equal(scored.components.corroborated, false);
  assert.ok(scored.reasons.some((r) => /held from the book/.test(r)));
  assert.equal(ledgerEligible(lone), true, "cohorts open for a priced positioning row either way");
});

test("a same-direction second lens opens the book gate", () => {
  const lone = structural();
  const insider = {
    id: 2, ticker: "TEST", actor_id: "a", lens: "insiders", kind: "open_market_buy",
    direction: "bearish", strength: 3, informed_at: "2026-11-19", observed_at: "2026-11-19",
    provenance_quality: 0.9, crowding: 0.1, price_at_disclosure: 100, price_usd: 100,
    source: "live", eligibility_rule: "always"
  };
  const scored = scoreIssuer(TICKER, [lone, insider], NOW, 100, new Map([["a", { id: "a" }]]), { version: LIVE_METHODOLOGY_VERSION });
  assert.equal(scored.components.corroborated, true);
  assert.equal(scored.components.book_eligible, true);
});

test("a high AIX carries the book gate without a second lens", () => {
  const fresh = structural({ observed_at: "2026-12-09", informed_at: "2026-12-09", ratio: 8 });
  const scored = scoreIssuer(TICKER, [fresh], NOW, 100, new Map(), { version: LIVE_METHODOLOGY_VERSION });
  assert.ok(scored.aix >= 72, `aIX ${scored.aix}`);
  assert.equal(scored.components.corroborated, false);
  assert.equal(scored.components.book_eligible, true);
});

test("a peer in the same lens is a repeat, not a second lens", () => {
  const lone = structural();
  const sameLens = structural({ id: 3, observed_at: "2026-11-19", informed_at: "2026-11-19" });
  const scored = scoreIssuer(TICKER, [lone, sameLens], NOW, 100, new Map(), { version: LIVE_METHODOLOGY_VERSION });
  assert.equal(scored.components.corroborated, false);
});
