// AIX-2: derived strength, inferred crowding, learned alpha and the unpriced gate.
// Fixture signals and a fake price context only; no network, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  scoreSignal, scoreIssuer, deriveStrength, inferCrowding, posteriorAlpha, priorForRole,
  entryPrice, isPriced, kindParams
} from "../src/scoring.js";
import { AIX2, LIVE_METHODOLOGY_VERSION, METHODOLOGY_VERSION } from "../src/config.js";

const NOW = new Date("2026-12-10T00:00:00Z");
const VERSION = LIVE_METHODOLOGY_VERSION;

const actor = (over = {}) => ({ id: "a", alpha: 0.5, role: "director", ...over });
const signal = (over = {}) => ({
  id: 1, ticker: "TEST", actor_id: "a", lens: "insiders", kind: "open_market_buy",
  direction: "bullish", strength: 3, informed_at: "2026-12-01", observed_at: "2026-12-03",
  provenance_quality: 1, crowding: 0, price_at_disclosure: 100, price_usd: 100, shares: 1000,
  value_usd: 100_000, source: "live", plan_flag: 0, accession: "A-1",
  row_key: "A-1|non_derivative|0", ...over
});
const opts = (over = {}) => ({ version: VERSION, ...over });
const issuer = { ticker: "TEST", name: "Test Co", sector: "Software" };
const one = new Map([["a", actor()]]);

/** A peer filing from another accession, `days` before the signal. */
function peer(id, over = {}) {
  return signal({
    id, accession: `A-${id}`, row_key: `A-${id}|non_derivative|0`, observed_at: "2026-12-02", ...over
  });
}

/* ------------------------------------------------------------- strength */

test("strength follows the value tiers", () => {
  for (const [value, expected] of [[40_000, 1], [60_000, 2], [160_000, 3], [600_000, 4], [2_100_000, 5]]) {
    const derived = deriveStrength(signal({ value_usd: value }), { role: "director" });
    assert.equal(derived.strength, expected, `value ${value}`);
    assert.equal(derived.value_source, "reported");
  }
});

test("tier boundaries land on the upper tier", () => {
  assert.equal(deriveStrength(signal({ value_usd: 50_000 }), { role: "director" }).strength, 2);
  assert.equal(deriveStrength(signal({ value_usd: 150_000 }), { role: "director" }).strength, 3);
  assert.equal(deriveStrength(signal({ value_usd: 500_000 }), { role: "director" }).strength, 4);
  assert.equal(deriveStrength(signal({ value_usd: 2_000_000 }), { role: "director" }).strength, 5);
});

test("a purchase by the CEO, CFO or a 10% owner adds one tier; a director does not", () => {
  for (const role of ["CEO", "Chief Executive Officer", "CFO", "ten_percent_owner"]) {
    const derived = deriveStrength(signal({ value_usd: 60_000 }), { role });
    assert.equal(derived.role_bonus, 1, role);
    assert.equal(derived.strength, 3, role);
  }
  const director = deriveStrength(signal({ value_usd: 60_000 }), { role: "director" });
  assert.equal(director.role_bonus, 0);
  assert.equal(director.strength, 2);
});

test("a sale removes one tier and a flagged 10b5-1 sale removes another", () => {
  const sale = deriveStrength(signal({ direction: "bearish", kind: "open_market_sell", value_usd: 600_000 }), { role: "director" });
  assert.equal(sale.sale_penalty, 1);
  assert.equal(sale.strength, 3);

  const plan = deriveStrength(
    signal({ direction: "bearish", kind: "plan_exit", plan_flag: 1, value_usd: 600_000 }),
    { role: "director" }
  );
  assert.equal(plan.sale_penalty, 1);
  assert.equal(plan.plan_penalty, 1);
  assert.equal(plan.strength, 2);
});

test("strength clamps to 1 and 5", () => {
  const floor = deriveStrength(signal({ direction: "bearish", kind: "plan_exit", plan_flag: 1, value_usd: 12_000 }), { role: "director" });
  assert.equal(floor.strength, 1);
  const ceiling = deriveStrength(signal({ value_usd: 4_000_000 }), { role: "CEO" });
  assert.equal(ceiling.strength, 5);
});

test("an unknown value holds the midpoint instead of the bottom tier", () => {
  const derived = deriveStrength(signal({ value_usd: null, price_usd: null, price_at_disclosure: 0, shares: null }), { role: "director" });
  assert.equal(derived.base, AIX2.unknownValueBase);
  assert.equal(derived.value_source, "unknown");
  assert.equal(derived.strength, 3);
});

test("a value is derived from shares and the entry price when the value is unknown", () => {
  const derived = deriveStrength(signal({ value_usd: null, shares: 4000, price_usd: 60 }), { role: "director" });
  assert.equal(derived.value_source, "computed");
  assert.equal(derived.value_usd, 240_000);
  assert.equal(derived.strength, 3);
});

test("three same-direction filings within five trading days are a cluster: +1 and a floor of 4", () => {
  const target = signal({ value_usd: 20_000, shares: 200 });
  const derived = deriveStrength(target, {
    role: "director",
    peers: [target, peer(2, { observed_at: "2026-12-02" }), peer(3, { observed_at: "2026-12-01" })]
  });
  assert.equal(derived.same_direction_5d, 3);
  assert.equal(derived.cluster, true);
  assert.equal(derived.cluster_bonus, 1);
  assert.equal(derived.strength, AIX2.clusterStrengthFloor);
  assert.equal(derived.kind, "cluster_buy");
});

test("two filings in the window are not a cluster", () => {
  const target = signal({ value_usd: 20_000 });
  const derived = deriveStrength(target, { peers: [target, peer(2)] });
  assert.equal(derived.same_direction_5d, 2);
  assert.equal(derived.cluster, false);
  assert.equal(derived.strength, 1);
  assert.equal(derived.kind, "open_market_buy");
});

test("the same accession counts once however many rows it carries", () => {
  const target = signal({ value_usd: 20_000 });
  const same = peer(2, { accession: "A-1", row_key: "A-1|non_derivative|1" });
  const derived = deriveStrength(target, { peers: [target, same] });
  assert.equal(derived.same_direction_5d, 1);
});

test("filings more than five trading days away do not cluster", () => {
  const target = signal({ value_usd: 20_000, observed_at: "2026-12-01" });
  const derived = deriveStrength(target, {
    peers: [target, peer(2, { observed_at: "2026-11-20" }), peer(3, { observed_at: "2026-11-19" })]
  });
  assert.equal(derived.cluster, false);
});

test("a sale cluster takes cluster_sell and is floored like any cluster", () => {
  const target = signal({ direction: "bearish", kind: "open_market_sell", value_usd: 60_000, observed_at: "2026-12-03" });
  const derived = deriveStrength(target, {
    peers: [target, peer(2, { direction: "bearish", kind: "open_market_sell" }), peer(3, { direction: "bearish", kind: "open_market_sell" })]
  });
  assert.equal(derived.cluster, true);
  assert.equal(derived.cluster_bonus, 1);
  assert.equal(derived.kind, "cluster_sell");
  assert.equal(derived.strength, 4);
});

/* ------------------------------------------------------------- crowding */

test("crowding starts at the base and rises with realized drift", () => {
  assert.equal(inferCrowding({ driftRatio: 0, repeatFilings: 1 }), 0.1);
  assert.equal(inferCrowding({ driftRatio: 0.5, repeatFilings: 1 }), 0.325);
  assert.equal(inferCrowding({ driftRatio: 1, repeatFilings: 1 }), 0.55);
  assert.equal(inferCrowding({ driftRatio: 4, repeatFilings: 1 }), 0.55);
});

test("crowding rises with repeat filings and clamps", () => {
  assert.equal(inferCrowding({ driftRatio: 0, repeatFilings: 3 }), 0.3);
  assert.equal(inferCrowding({ driftRatio: 0, repeatFilings: 30 }), AIX2.crowdingMax);
  assert.equal(inferCrowding({ driftRatio: -2, repeatFilings: 1 }), AIX2.crowdingMin);
});

/* ---------------------------------------------------------------- alpha */

test("role priors are the documented constants", () => {
  assert.equal(priorForRole("CEO"), 0.65);
  assert.equal(priorForRole("Chief Financial Officer"), 0.55);
  assert.equal(priorForRole("director"), 0.5);
  assert.equal(priorForRole("ten_percent_owner"), 0.6);
  assert.equal(priorForRole("other"), 0.5);
});

test("posterior alpha starts at the prior and moves with cohort evidence", () => {
  assert.equal(posteriorAlpha({ role: "CEO", cohorts: 0, hits: 0 }).alpha, 0.65);
  // (5 × 1 + 20 × .65) / 25 = 0.72
  assert.equal(posteriorAlpha({ role: "CEO", cohorts: 5, hits: 5 }).alpha, 0.72);
  // (20 × 0 + 20 × .65) / 40 = 0.325
  assert.equal(posteriorAlpha({ role: "CEO", cohorts: 20, hits: 0 }).alpha, 0.325);
});

test("posterior alpha clamps and is unusable below five cohorts", () => {
  assert.equal(posteriorAlpha({ role: "CEO", cohorts: 200, hits: 200 }).alpha, AIX2.alphaMax);
  assert.equal(posteriorAlpha({ role: "director", cohorts: 200, hits: 0 }).alpha, AIX2.alphaMin);
  assert.equal(posteriorAlpha({ role: "CEO", cohorts: 4, hits: 4 }).usable, false);
  assert.equal(posteriorAlpha({ role: "CEO", cohorts: 5, hits: 5 }).usable, true);
});

/* ------------------------------------------------------------ kind params */

test("half-lives and expected moves differ for purchases and sales", () => {
  assert.equal(kindParams("open_market_buy", VERSION).expected, 0.05);
  assert.equal(kindParams("open_market_buy", VERSION).halfLife, 21);
  assert.equal(kindParams("open_market_sell", VERSION).expected, 0.04);
  assert.equal(kindParams("open_market_sell", VERSION).halfLife, 24);
  assert.equal(kindParams("plan_exit", VERSION).expected, 0.04);
  assert.equal(kindParams("cluster_buy", VERSION).halfLife, 18);
  assert.equal(kindParams("cluster_buy", VERSION).expected, 0.05);
  assert.equal(kindParams("cluster_sell", VERSION).halfLife, 18);
  assert.equal(kindParams("cluster_sell", VERSION).expected, 0.04);
  assert.equal(kindParams("cluster_sell", VERSION).label, "Cluster insider sale");
});

/* ------------------------------------------------------ signal component */

test("a priced purchase reports every derived input and its reasons", () => {
  const scored = scoreSignal(signal({ value_usd: 600_000 }), actor({ role: "CEO" }), NOW, 100, opts());
  assert.equal(scored.components.strength, 5);
  assert.equal(scored.components.strength_base, 4);
  assert.equal(scored.components.role_bonus, 1);
  assert.equal(scored.components.sale_penalty, 0);
  assert.equal(scored.components.plan_penalty, 0);
  assert.equal(scored.components.cluster_bonus, 0);
  assert.equal(scored.components.priced, true);
  assert.equal(scored.components.alpha_prior, 0.65);
  assert.equal(scored.components.alpha_usable, false);
  assert.ok(scored.reasons.some((r) => /\$600k/.test(r)));
  assert.ok(scored.reasons.some((r) => /CEO purchase/.test(r)));
  assert.ok(scored.reasons.some((r) => /alpha/.test(r)));
});

test("crowding components expose drift and repeat counts", () => {
  const scored = scoreSignal(signal({ value_usd: 600_000 }), actor(), NOW, 110, opts());
  // realized +10% against a 5% expected move is 2× expected: drift term saturates.
  assert.equal(scored.components.drift_ratio, 2);
  assert.equal(scored.components.crowding, 0.55);
  assert.ok(scored.reasons.some((r) => /already moved/.test(r)));
});

test("an unpriced signal reports itself and weighs nothing", () => {
  const scored = scoreSignal(
    signal({ price_usd: null, price_at_disclosure: 0, value_usd: null }),
    actor(), NOW, 0, opts()
  );
  assert.equal(scored.components.priced, false);
  assert.equal(scored.inIndex, false);
  assert.equal(scored.weight, 0);
  assert.ok(scored.reasons.some((r) => /unpriced/i.test(r)));
});

test("a fallback close is a usable price, not an unpriced signal", () => {
  const fallback = signal({ price_usd: null, price_at_disclosure: 42, price_fallback: 1 });
  assert.equal(entryPrice(fallback), 42);
  assert.equal(isPriced(fallback), true);
  assert.equal(scoreSignal(fallback, actor(), NOW, 42, opts()).inIndex, true);
});

test("a zero transaction price with no resolved close is unpriced", () => {
  const zero = signal({ price_usd: 0, price_at_disclosure: 0 });
  assert.equal(entryPrice(zero), null);
  assert.equal(isPriced(zero), false);
});

test("with no current close the drift is neutral rather than a fake loss", () => {
  const scored = scoreSignal(signal(), actor(), NOW, 0, opts());
  assert.equal(scored.components.priced, true);
  assert.equal(scored.components.realized, 0);
  assert.equal(scored.components.drift_ratio, 0);
  assert.equal(scored.components.crowding, 0.1);

  const issuerScore = scoreIssuer(issuer, [signal()], NOW, 0, one, opts());
  assert.equal(issuerScore.priced_since, 0);
  assert.ok(!issuerScore.reasons.some((r) => /price already/.test(r)));
});

/* ------------------------------------------------------------- issuance */

test("only priced signals reach AIX and unpriced ones stay in history", () => {
  const priced = signal({ value_usd: 600_000 });
  const unpriced = signal({ id: 2, accession: "A-2", row_key: "A-2|non_derivative|0", price_usd: null, price_at_disclosure: 0, value_usd: null });
  const onlyPriced = scoreIssuer(issuer, [priced], NOW, 100, one, opts());
  const mixed = scoreIssuer(issuer, [priced, unpriced], NOW, 100, one, opts());

  assert.equal(mixed.signal_count, 2);
  assert.equal(mixed.eligible_count, 1);
  assert.equal(mixed.components.unpriced_count, 1);
  assert.equal(mixed.aix, onlyPriced.aix);
  assert.ok(mixed.reasons.some((r) => /1 of 2 signals priced/.test(r)));
});

test("an issuer with only unpriced signals scores zero, ambient", () => {
  const unpriced = signal({ price_usd: null, price_at_disclosure: 0 });
  const scored = scoreIssuer(issuer, [unpriced], NOW, 0, one, opts());
  assert.equal(scored.aix, 0);
  assert.equal(scored.direction, "neutral");
  assert.equal(scored.tier, "ambient");
  assert.equal(scored.components.priced_count, 0);
  assert.ok(scored.reasons.some((r) => /unpriced/i.test(r)));
});

test("derived strength and crowding are reported on the issuer score", () => {
  const scored = scoreIssuer(issuer, [signal({ value_usd: 600_000 })], NOW, 110, one, opts());
  assert.equal(scored.components.derived_strength, 4);
  assert.equal(scored.components.drift_ratio, 2);
  assert.equal(scored.components.repeat_filings_30d, 1);
  assert.equal(scored.components.alpha_usable, false);
  assert.equal(typeof scored.components.mean_alpha, "number");
});

test("a cluster raises derived strength and conviction for the same evidence", () => {
  const target = signal({ value_usd: 20_000 });
  const alone = scoreIssuer(issuer, [target], NOW, 100, one, opts());
  const clustered = scoreIssuer(
    issuer,
    [target, peer(2), peer(3)],
    NOW, 100, one, opts()
  );
  assert.ok(clustered.components.derived_strength > alone.components.derived_strength);
  assert.ok(clustered.components.conviction > alone.components.conviction);
  assert.equal(clustered.components.clusters, 3);
  // The repeat filings also raise crowding, which the tanh ceiling can outweigh once saturated.
  assert.ok(clustered.components.crowding > alone.components.crowding);
});

test("crowding never raises AIX under aix-2", () => {
  const calm = scoreIssuer(issuer, [signal()], NOW, 100, one, opts());
  const ran = scoreIssuer(issuer, [signal()], NOW, 130, one, opts());
  assert.ok(ran.components.crowding > calm.components.crowding);
  assert.ok(ran.aix < calm.aix);
});

test("aix-2 stamps its own version and derives strength while aix-1 keeps the row", () => {
  const row = signal({ strength: 5, value_usd: 40_000 });
  const legacy = scoreSignal(row, actor(), NOW, 100, { version: METHODOLOGY_VERSION });
  const live = scoreSignal(row, actor(), NOW, 100, opts());
  assert.equal(legacy.components.strength, 5);
  assert.equal(live.components.strength, 1);
  assert.equal(legacy.methodology_version, METHODOLOGY_VERSION);
  assert.equal(live.methodology_version, VERSION);

  assert.equal(scoreIssuer(issuer, [row], NOW, 100, one, opts()).methodology_version, VERSION);
  assert.equal(scoreIssuer(issuer, [row], NOW, 100, one).methodology_version, METHODOLOGY_VERSION);
});

test("cohort evidence moves the posterior alpha and becomes usable at five", () => {
  const actorWith = (over) => new Map([["a", actor(over)]]);
  const noEvidence = scoreSignal(signal(), actor(), NOW, 100, opts());
  const thin = scoreSignal(signal(), actor({ cohort_n: 3, cohort_hits: 3 }), NOW, 100, opts());
  const proven = scoreSignal(signal(), actor({ cohort_n: 20, cohort_hits: 20 }), NOW, 100, opts());
  assert.ok(thin.components.alpha > noEvidence.components.alpha);
  assert.ok(proven.components.alpha > thin.components.alpha);
  assert.equal(proven.components.alpha_usable, true);
  assert.ok(proven.weight > noEvidence.weight);
  assert.equal(actorWith({}).get("a").role, "director");
});

test("an actor without a role falls back to the generic prior, never a crash", () => {
  const scored = scoreSignal(signal(), null, NOW, 100, opts());
  assert.equal(scored.components.alpha_prior, AIX2.rolePriorDefault);
});
