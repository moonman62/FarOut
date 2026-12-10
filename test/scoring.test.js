import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreSignal, scoreIssuer, tierFor, daysBetween } from "../src/scoring.js";
import { KINDS } from "../src/config.js";

const NOW = new Date("2026-12-10T00:00:00Z");
const actor = (alpha = 0.8, id = "a") => ({ id, alpha });
const signal = (over = {}) => ({
  id: 1, ticker: "TEST", actor_id: "a", lens: "insiders", kind: "open_market_buy",
  direction: "bullish", strength: 3, informed_at: "2026-12-01", observed_at: "2026-12-03",
  provenance_quality: 1, crowding: 0.3, price_at_disclosure: 100, ...over
});
const issuer = { ticker: "TEST", name: "Test Co", sector: "Software" };
const map = new Map([["a", actor()]]);

test("recency halves at exactly one half-life", () => {
  const half = KINDS.open_market_buy.halfLife;
  const ago = (days) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
  const atZero = scoreSignal(signal({ observed_at: ago(0) }), actor(), NOW, 100);
  const atHalf = scoreSignal(signal({ observed_at: ago(half) }), actor(), NOW, 100);
  assert.ok(Math.abs(atHalf.recency - atZero.recency / 2) < 1e-9);
});

test("stronger signals weigh more", () => {
  const weak = scoreSignal(signal({ strength: 2 }), actor(), NOW, 100);
  const strong = scoreSignal(signal({ strength: 5 }), actor(), NOW, 100);
  assert.ok(strong.weight > weak.weight);
});

test("more reliable actors weigh more", () => {
  const low = scoreSignal(signal(), actor(0.2), NOW, 100);
  const high = scoreSignal(signal(), actor(0.95), NOW, 100);
  assert.ok(high.weight > low.weight);
});

test("realized drift reduces remaining edge and edge never goes below zero", () => {
  const fresh = scoreSignal(signal(), actor(), NOW, 100);
  const ran = scoreSignal(signal(), actor(), NOW, 108);
  const overran = scoreSignal(signal(), actor(), NOW, 200);
  assert.ok(ran.edgeRemaining < fresh.edgeRemaining);
  assert.equal(overran.edgeRemaining, 0);
});

test("bearish drift in the wrong direction raises edge", () => {
  const bearish = signal({ direction: "bearish" });
  const fresh = scoreSignal(bearish, actor(), NOW, 100);
  const movedAgainst = scoreSignal(bearish, actor(), NOW, 103);
  const movedWith = scoreSignal(bearish, actor(), NOW, 97);
  assert.equal(fresh.edgeRemaining, 1);
  assert.equal(movedAgainst.edgeRemaining, 1);
  assert.ok(Math.abs(movedWith.edgeRemaining - 0.5) < 1e-9);
});

test("signals past three half-lives are ineligible", () => {
  const old = scoreSignal(signal({ observed_at: "2026-09-01" }), actor(), NOW, 100);
  assert.equal(old.eligible, false);
});

test("empty issuer scores zero and neutral", () => {
  const s = scoreIssuer(issuer, [], NOW, 100, map);
  assert.equal(s.aix, 0);
  assert.equal(s.direction, "neutral");
  assert.equal(s.tier, "ambient");
});

test("AIX is bounded 0-100 and always carries components + version", () => {
  const many = Array.from({ length: 8 }, (_, i) => signal({ id: i, observed_at: "2026-12-09" }));
  const s = scoreIssuer(issuer, many, NOW, 100, map);
  assert.ok(s.aix >= 0 && s.aix <= 100);
  assert.equal(typeof s.components.conviction, "number");
  assert.equal(s.methodology_version, "aix-1");
  assert.ok(s.reasons.length > 0);
});

test("crowding never raises AIX", () => {
  const low = scoreIssuer(issuer, [signal({ crowding: 0.1 })], NOW, 100, map);
  const high = scoreIssuer(issuer, [signal({ crowding: 0.9 })], NOW, 100, map);
  assert.ok(high.aix < low.aix);
});

test("corroboration never lowers AIX", () => {
  const one = scoreIssuer(issuer, [signal()], NOW, 100, map);
  const two = scoreIssuer(issuer, [signal(), signal({ id: 2, actor_id: "b" })], NOW, 100, new Map([["a", actor()], ["b", actor(0.7, "b")]]));
  assert.ok(two.components.corroboration_bonus > one.components.corroboration_bonus);
  assert.ok(two.aix >= one.aix);
});

test("fresher evidence outranks stale evidence", () => {
  const fresh = scoreIssuer(issuer, [signal({ observed_at: "2026-12-09" })], NOW, 100, map);
  const stale = scoreIssuer(issuer, [signal({ observed_at: "2026-11-01" })], NOW, 100, map);
  assert.ok(fresh.aix > stale.aix);
});

test("tiers sit on documented boundaries", () => {
  assert.equal(tierFor(72), "critical");
  assert.equal(tierFor(58), "high");
  assert.equal(tierFor(42), "watch");
  assert.equal(tierFor(41), "ambient");
});

test("daysBetween is whole-day arithmetic across DST-free UTC", () => {
  assert.equal(daysBetween(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-11T00:00:00Z")), 10);
});

test("consensus gap is negative for bearish conviction", () => {
  const bear = signal({ direction: "bearish" });
  const s = scoreIssuer(issuer, [bear], NOW, 90, map);
  assert.ok(s.consensus_gap < 0);
  assert.equal(s.direction, "bearish");
});

test("an unpriced issuer and signal still score finite numbers", () => {
  const scored = scoreSignal(signal({ price_at_disclosure: 0 }), actor(), NOW, 0);
  assert.ok(Number.isFinite(scored.realized));
  assert.ok(Number.isFinite(scored.edgeRemaining));
  const scored_no_price = scoreIssuer(issuer, [signal({ price_at_disclosure: 0 })], NOW, 0, map);
  assert.ok(Number.isFinite(scored_no_price.aix), "aix");
  assert.ok(Number.isFinite(scored_no_price.components.edge), "edge component");
});
