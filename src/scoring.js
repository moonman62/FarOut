// Pure scoring. No I/O, no clock reads: callers pass `now`.
//
// Two methodologies live here. `aix-1` is the authored demo model: strength and crowding arrive
// on the row and alpha is seeded. `aix-2` is the live model (ADR-0007): strength and crowding are
// derived from the filing, alpha is shrunk toward a role prior, and a signal without a usable
// entry price stays in history but contributes nothing to AIX. Versions never mix in one score.

import {
  AIX2, AIX2_KINDS, KINDS, WEIGHTS, CORROBORATION_WINDOW_DAYS, MAX_INDEX_AGE_HALFLIVES, TIERS,
  METHODOLOGY_VERSION, LIVE_METHODOLOGY_VERSION
} from "./config.js";
import { isEligible } from "./sources/contract.js";

const DAY_MS = 86_400_000;

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const round = (n, places = 4) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

export function daysBetween(from, to) {
  return (to.getTime() - from.getTime()) / DAY_MS;
}

const asDate = (value) => (value instanceof Date ? value : new Date(value));
const utcDay = (value) => {
  const d = asDate(value);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

/** Weekdays strictly after `a` up to `b`, in either order. Holidays are not modelled. */
export function tradingDaysBetween(a, b) {
  let from = utcDay(a);
  let to = utcDay(b);
  if (from > to) [from, to] = [to, from];
  let days = 0;
  for (let at = from + DAY_MS; at <= to; at += DAY_MS) {
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days++;
  }
  return days;
}

export const isAix2 = (version) => version === LIVE_METHODOLOGY_VERSION;

export function tierFor(aix) {
  return TIERS.find((t) => aix >= t.min)?.id ?? "ambient";
}

export function directionSign(direction) {
  return direction === "bearish" ? -1 : 1;
}

/* ------------------------------------------------------- derived inputs */

/** One of `ceo`, `cfo`, `director`, `ten_percent_owner` or `other`; titles fold into their role. */
export function roleKey(role) {
  const value = String(role ?? "").toLowerCase();
  if (/chief executive|\bceo\b/.test(value)) return "ceo";
  if (/chief financial|\bcfo\b/.test(value)) return "cfo";
  if (/ten[_ ]?percent|\b10\s*%/.test(value)) return "ten_percent_owner";
  if (/director/.test(value)) return "director";
  return "other";
}

export function priorForRole(role) {
  return AIX2.rolePriors[roleKey(role)] ?? AIX2.rolePriorDefault;
}

/** Provenance of the artifact class, never below the source's declared floor. */
export function effectiveProvenance(signal) {
  const floor = Number(signal.provenance_floor);
  const quality = Number(signal.provenance_quality) || 0;
  return Number.isFinite(floor) ? Math.max(quality, floor) : quality;
}

/** The source's reliability discount, as a 0–1 multiplier. */
export function reliabilityFactor(signal) {
  const discount = Number(signal.reliability_discount);
  const value = Number.isFinite(discount) ? clamp(discount, 0, 1) : 0;
  return 1 - value;
}

/** The price an entry is scored against: the reported transaction price, else the cached close. */
export function entryPrice(signal) {
  for (const raw of [signal.price_usd, signal.price_at_disclosure]) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * A price is usable when the row resolved one: a reported transaction price, or a cached close the
 * store recorded with `price_fallback`. A live row without `price_usd` never resolved, even when
 * an older authored price sits on the row.
 */
export function isPriced(signal) {
  if (signal.source === "live") {
    const reported = Number(signal.price_usd);
    if (Number.isFinite(reported) && reported > 0) return true;
    return Boolean(signal.price_fallback) && entryPrice(signal) != null;
  }
  return entryPrice(signal) != null;
}

const filingKey = (signal) => signal.accession ?? signal.row_key ?? signal.external_id ?? `signal:${signal.id}`;

/** Distinct same-direction filings around this one inside the cluster or repeat window. */
function sameDirectionFilings(signal, peers, window) {
  const target = signal.direction;
  const keys = new Set([filingKey(signal)]);
  const limit = window === "cluster" ? AIX2.clusterWindowTradingDays : AIX2.repeatWindowDays;
  for (const peer of peers ?? []) {
    if (peer === signal || peer.direction !== target) continue;
    if (peer.row_key && peer.row_key === signal.row_key) continue;
    if (peer.id != null && signal.id != null && peer.id === signal.id) continue;
    // An unpriced filing is history, not consensus: it must not move another signal's counts.
    if (!isPriced(peer)) continue;
    const days = window === "cluster"
      ? tradingDaysBetween(signal.observed_at, peer.observed_at)
      : Math.abs(daysBetween(asDate(peer.observed_at), asDate(signal.observed_at)));
    if (days <= limit) keys.add(filingKey(peer));
  }
  return keys.size;
}

function valueBase(value) {
  if (!Number.isFinite(value)) return AIX2.unknownValueBase;
  return 1 + AIX2.valueTiers.filter((edge) => value >= edge).length;
}

const ROLE_LABELS = { ceo: "CEO", cfo: "CFO", ten_percent_owner: "10% owner", director: "director", other: "insider" };

const money = (value) =>
  value >= 1_000_000 ? `$${round(value / 1_000_000, 1)}M`
  : value >= 1_000 ? `$${round(value / 1_000, 0)}k`
  : `$${Math.round(value)}`;

/**
 * AIX-2 strength: value tier, role bonus, sale and plan penalties, cluster bonus, clamped 1–5.
 * A derived cluster takes `cluster_buy` or `cluster_sell` from its direction and never scores
 * below 4. Unknown values are unknown, not zero: they hold the midpoint, and a value is computed
 * from shares × entry price when the transaction price is unreported but a close exists.
 */
export function deriveStrength(signal, { role = null, peers = [] } = {}) {
  const given = Number(signal.value_usd);
  const shares = Number(signal.shares);
  // The reported (unadjusted) price values the trade; the adjusted one drives drift.
  const price = Number.isFinite(Number(signal.raw_entry_price)) && Number(signal.raw_entry_price) > 0
    ? Number(signal.raw_entry_price)
    : entryPrice(signal);
  let valueUsd = Number.isFinite(given) && given > 0 ? given : null;
  let valueSource = valueUsd == null ? "unknown" : signal.price_fallback ? "fallback_close" : "reported";
  if (valueUsd == null && Number.isFinite(shares) && shares > 0 && price != null) {
    valueUsd = shares * price;
    valueSource = signal.price_fallback ? "fallback_close" : "computed";
  }

  const base = valueBase(valueUsd);
  const sale = signal.direction === "bearish";
  const key = roleKey(role);
  const roleBonus = !sale && AIX2.roleBonusRoles.includes(key) ? 1 : 0;
  const salePenalty = sale ? 1 : 0;
  const planPenalty = sale && signal.plan_flag ? 1 : 0;

  const sameDirection5d = sameDirectionFilings(signal, peers, "cluster");
  const cluster = sameDirection5d >= AIX2.clusterFilings;
  const clusterBonus = cluster ? 1 : 0;
  const raw = base + roleBonus - salePenalty - planPenalty + clusterBonus;
  // The kind follows the direction of the cluster and the floor belongs to every cluster. A sale
  // cluster gets its own kind so its sale-sized decay and expected move survive the cluster label.
  const kind = cluster ? (sale ? "cluster_sell" : "cluster_buy") : signal.kind;
  const strength = clamp(cluster ? Math.max(AIX2.clusterStrengthFloor, raw) : raw, 1, 5);

  return {
    strength,
    kind,
    base,
    value_usd: valueUsd,
    value_source: valueSource,
    role_bonus: roleBonus,
    sale_penalty: salePenalty,
    plan_penalty: planPenalty,
    cluster_bonus: clusterBonus,
    same_direction_5d: sameDirection5d,
    cluster,
    role: key
  };
}

/** Crowding from realized drift and repeat filings; clamped 0.05–0.95, base 0.10. */
export function inferCrowding({ driftRatio = 0, repeatFilings = 1 } = {}) {
  const ratio = Number.isFinite(driftRatio) ? driftRatio : 0;
  const repeats = Math.max(1, Number(repeatFilings) || 1);
  return round(clamp(
    AIX2.crowdingBase + AIX2.crowdingDrift * Math.min(1, ratio) + AIX2.crowdingRepeat * (repeats - 1),
    AIX2.crowdingMin,
    AIX2.crowdingMax
  ));
}

/**
 * Shrunk posterior alpha: `(n × empirical + 20 × role_prior) / (n + 20)`, clamped 0.15–0.90.
 * The prior alone is returned before any cohort evidence exists; it is flagged unusable under five.
 */
export function posteriorAlpha({ role = null, cohorts = 0, hits = 0 } = {}) {
  const prior = priorForRole(role);
  const n = Math.max(0, Math.floor(Number(cohorts) || 0));
  const won = Math.min(n, Math.max(0, Number(hits) || 0));
  const empirical = n ? won / n : prior;
  const alpha = n
    ? clamp((n * empirical + AIX2.alphaShrinkage * prior) / (n + AIX2.alphaShrinkage), AIX2.alphaMin, AIX2.alphaMax)
    : prior;
  return {
    alpha: round(alpha, 6),
    prior: round(prior, 6),
    cohorts: n,
    hits: won,
    empirical: round(empirical, 6),
    usable: n >= AIX2.alphaUsableCohorts
  };
}

/** Half-life and expected move for a kind under the selected version. */
export function kindParams(kind, version = METHODOLOGY_VERSION) {
  const base = KINDS[kind] ?? KINDS.open_market_buy;
  const override = isAix2(version) ? AIX2_KINDS[kind] : null;
  return override ? { ...base, ...override } : base;
}

function strengthReasons(derived, { priced, crowding, driftRatio, repeats }) {
  const reasons = [];
  if (derived.value_usd == null) {
    reasons.push(`value unknown — strength held at the midpoint ${AIX2.unknownValueBase}`);
  } else {
    reasons.push(`${money(derived.value_usd)} ${derived.sale_penalty ? "sale" : "purchase"} — value tier ${derived.base}`);
    if (derived.value_source === "fallback_close") reasons.push("value from the cached close, transaction price unreported");
  }
  if (derived.role_bonus) reasons.push(`${ROLE_LABELS[derived.role]} purchase adds a tier`);
  if (derived.sale_penalty) reasons.push("a sale removes a tier");
  if (derived.plan_penalty) reasons.push("a flagged 10b5-1 sale removes another");
  if (derived.cluster) {
    reasons.push(`${derived.same_direction_5d} same-direction filings within ${AIX2.clusterWindowTradingDays} trading days — kind ${derived.kind}, strength floored at ${AIX2.clusterStrengthFloor}`);
  }
  if (driftRatio > 0) reasons.push(`price already moved ${(driftRatio * 100).toFixed(0)}% of the expected move`);
  if (repeats > 1) reasons.push(`${repeats} same-direction filings in ${AIX2.repeatWindowDays} days`);
  reasons.push(`crowding ${crowding}`);
  if (!priced) reasons.push("unpriced: no entry price — kept in history and excluded from AIX");
  return reasons;
}

/**
 * Score one signal.
 *
 * @param {object} signal mapped signal row
 * @param {object|null} actor its actor (role is used for the aix-2 prior)
 * @param {Date|string} now
 * @param {number} priceNow current issuer price
 * @param {{version?:string, peers?:object[]}} options `peers` is the issuer's signal list; the
 *        caller passes it so cluster, repeat and derived inputs need no I/O.
 * @returns score evidence including `components`, `reasons`, `inIndex` and the version
 */
export function scoreSignal(signal, actor, now, priceNow, { version = METHODOLOGY_VERSION, peers = [signal] } = {}) {
  const t = asDate(now);
  const observed = asDate(signal.observed_at);
  const informed = asDate(signal.informed_at);
  const live = isAix2(version);
  const params = kindParams(signal.kind, version);
  const halfLife = params.halfLife;
  // The kind table dictates the move where it has an entry; the source descriptor is the fallback.
  const kindHasMove = !live || Object.hasOwn(AIX2_KINDS, signal.kind);
  const expected = !kindHasMove && Number(signal.expected_move) > 0 ? Number(signal.expected_move) : params.expected;

  const ageDays = Math.max(0, daysBetween(observed, t));
  const lagDays = Math.max(0, daysBetween(informed, observed));

  const derived = live ? deriveStrength(signal, { role: actor?.role ?? null, peers }) : null;
  const strength = live ? derived.strength : signal.strength;

  const posterior = live ? posteriorAlpha({ role: actor?.role ?? null, cohorts: actor?.cohort_n, hits: actor?.cohort_hits }) : null;
  const alpha = live ? posterior.alpha : actor ? actor.alpha : null;
  const reliability = (actor && alpha != null
    ? WEIGHTS.reliabilityFloor + WEIGHTS.reliabilitySpan * alpha
    : WEIGHTS.structuralReliability) * reliabilityFactor(signal);

  const quality = (strength / 5) * effectiveProvenance(signal) * reliability;
  const recency = 0.5 ** (ageDays / halfLife);
  const lagValue = clamp(Math.log1p(lagDays) / Math.log1p(WEIGHTS.lagSaturationDays), 0, 1);

  // Ticket 06 owns prices. Aix-1 keeps its authored price; aix-2 requires a price the store
  // resolved, and an unpriced signal earns no weight even before the issuer filter runs.
  const priced = live ? isPriced(signal) : priceNow > 0 && signal.price_at_disclosure > 0;
  const entry = entryPrice(signal);
  // Without a current close there is no observed drift; neutral beats a fake −100%.
  const hasNow = Number(priceNow) > 0;
  const realized = priced && entry && hasNow ? directionSign(signal.direction) * (Number(priceNow) / entry - 1) : 0;
  const driftRatio = priced && hasNow && expected > 0 ? realized / expected : 0;
  const edgeRemaining = priced ? clamp(1 - realized / expected, 0, 1) : 0.5;
  const repeats = live ? sameDirectionFilings(signal, peers, "repeat") : 1;
  const crowding = live ? inferCrowding({ driftRatio, repeatFilings: repeats }) : signal.crowding;
  // The source's eligibility rule decides index membership; a source with no rule is always eligible.
  const eligibleByRule = signal.eligibility_rule ? isEligible(signal.eligibility_rule, signal) : true;
  // A filer the official list has not identified cannot carry actor alpha, so it waits in the queue.
  const identityResolved = !actor || actor.status !== "unresolved";
  const inIndex = (live ? priced : true) && eligibleByRule && identityResolved;

  const base = quality * recency * (WEIGHTS.lagFloor + WEIGHTS.lagSpan * lagValue);

  const components = {
    strength: round(strength, 2),
    priced: inIndex,
    crowding: round(crowding),
    realized: round(realized),
    drift_ratio: round(driftRatio),
    repeat_filings_30d: repeats,
    edge: round(edgeRemaining)
  };
  if (live) {
    Object.assign(components, {
      strength_base: derived.base,
      value_usd: derived.value_usd == null ? null : round(derived.value_usd, 2),
      value_source: derived.value_source,
      role_bonus: derived.role_bonus,
      sale_penalty: derived.sale_penalty,
      plan_penalty: derived.plan_penalty,
      cluster_bonus: derived.cluster_bonus,
      cluster: derived.cluster,
      same_direction_5d: derived.same_direction_5d,
      kind: derived.kind,
      half_life_days: halfLife,
      expected_move: expected,
      eligible_by_rule: eligibleByRule,
      alpha: posterior.alpha,
      alpha_prior: posterior.prior,
      alpha_cohorts: posterior.cohorts,
      alpha_empirical: posterior.empirical,
      alpha_usable: posterior.usable,
      split_adjustment: signal.split_factor ?? 1
    });
    components.reasons = strengthReasons(derived, { priced, crowding, driftRatio, repeats });
    if (!eligibleByRule) components.reasons.push(`excluded by the source eligibility rule "${signal.eligibility_rule}"`);
    if (!identityResolved) components.reasons.push("unresolved filer: the identity queue holds it out of AIX");
    if (posterior.usable) {
      components.reasons.push(`actor alpha ${posterior.alpha} from ${posterior.cohorts} cohorts against a ${posterior.prior} prior`);
    } else {
      components.reasons.push(`actor alpha ${posterior.alpha} held near the ${posterior.prior} prior — thin at ${posterior.cohorts} cohort(s), usable from ${AIX2.alphaUsableCohorts}`);
    }
  }

  return {
    weight: inIndex ? base : 0,
    quality,
    recency,
    lagDays,
    lagValue,
    realized,
    edgeRemaining,
    crowding,
    priced,
    inIndex,
    eligible: ageDays <= halfLife * MAX_INDEX_AGE_HALFLIVES,
    ageDays,
    components,
    reasons: components.reasons ?? [],
    methodology_version: version
  };
}

export function scoreIssuer(issuer, signals, now, priceNow, actorById, { version = METHODOLOGY_VERSION } = {}) {
  const t = asDate(now);
  const live = isAix2(version);
  const scored = signals
    .map((s) => {
      const actor = s.actor_id ? actorById.get(s.actor_id) : null;
      return { signal: s, actor, ...scoreSignal(s, actor, t, priceNow, { version, peers: signals }) };
    })
    .filter((s) => s.eligible);

  // AIX-2 gating: unpriced signals reach history's counts and reasons but never the index.
  const indexed = live ? scored.filter((s) => s.inIndex) : scored;
  const unpriced = live ? scored.length - indexed.length : 0;

  const bull = indexed.filter((s) => s.signal.direction === "bullish");
  const bear = indexed.filter((s) => s.signal.direction === "bearish");
  const bullSum = bull.reduce((n, s) => n + s.weight, 0);
  const bearSum = bear.reduce((n, s) => n + s.weight, 0);
  const dominant = bullSum >= bearSum ? bull : bear;
  const direction = dominant.length === 0 ? "neutral" : bullSum >= bearSum ? "bullish" : "bearish";

  const top = dominant.slice(0, 3);
  const conviction = top.reduce((n, s) => n + s.weight, 0);
  const newest = indexed[0];

  const windowStart = newest ? asDate(newest.signal.observed_at).getTime() - CORROBORATION_WINDOW_DAYS * DAY_MS : 0;
  const actors = new Set(
    dominant
      .filter((s) => s.actor && asDate(s.signal.observed_at).getTime() >= windowStart)
      .map((s) => s.actor.id)
  );
  const corroborationBonus = WEIGHTS.corroborationStep * Math.min(WEIGHTS.corroborationCap, Math.max(0, actors.size - 1));

  const dominantAge = newest ? daysBetween(asDate(newest.signal.observed_at), t) : Infinity;
  const freshness = Number.isFinite(dominantAge) ? 0.5 ** (Math.max(0, dominantAge) / WEIGHTS.freshnessHalfLife) : 0;

  const weightedMean = (key) => {
    const pool = dominant.length ? dominant : indexed;
    const total = pool.reduce((n, s) => n + s.weight, 0);
    if (!total) return key === "edgeRemaining" ? 0.5 : 0;
    return pool.reduce((n, s) => n + s.weight * s[key], 0) / total;
  };
  const weightedComponent = (key) => {
    const pool = dominant.length ? dominant : indexed;
    const total = pool.reduce((n, s) => n + s.weight, 0);
    if (!total) return 0;
    return pool.reduce((n, s) => n + s.weight * (s.components[key] ?? 0), 0) / total;
  };
  const crowdingValue = weightedMean("crowding");
  const edge = dominant.length ? weightedMean("edgeRemaining") : 0.5;
  const lensCompleteness = new Set(scored.map((s) => s.signal.lens)).size / 3;
  const meanProvenance = scored.length ? scored.reduce((n, s) => n + effectiveProvenance(s.signal), 0) / scored.length : 0;

  const confidence = clamp(0.5 * meanProvenance + 0.3 * Math.min(1, actors.size / 3) + 0.2 * lensCompleteness, 0, 1);

  let aix = 0;
  if (dominant.length) {
    const raw = (conviction * (1 + corroborationBonus) * 100) / WEIGHTS.scaleDivisor;
    const base = 100 * Math.tanh(raw / WEIGHTS.tanhDivisor);
    const crowdFactor = WEIGHTS.crowdingFloor + WEIGHTS.crowdingSpan * (1 - crowdingValue);
    const edgeFactor = WEIGHTS.edgeFloor + WEIGHTS.edgeSpan * edge;
    const freshFactor = WEIGHTS.freshnessFloor + WEIGHTS.freshnessSpan * freshness;
    aix = Math.round(clamp(base * crowdFactor * edgeFactor * freshFactor, 0, 100));
  }

  const consensusGap = Math.round(100 * Math.tanh((bullSum - bearSum) / 2));
  const pricedSince = issuer && dominant.length && Number(priceNow) > 0 && startPrice(dominant)
    ? round(directionSign(direction) * (priceNow / startPrice(dominant) - 1), 4)
    : 0;

  const components = {
    conviction: round(conviction),
    crowding: round(crowdingValue),
    edge: round(edge),
    corroboration_bonus: round(corroborationBonus),
    corroborating_actors: actors.size,
    freshness: round(freshness),
    lag_days: round(weightedMean("lagDays"), 1),
    lens_completeness: round(lensCompleteness),
    mean_provenance: round(meanProvenance),
    confidence: round(confidence),
    version
  };
  if (live) {
    Object.assign(components, {
      derived_strength: round(weightedComponent("strength"), 2),
      drift_ratio: round(weightedComponent("drift_ratio")),
      repeat_filings_30d: round(weightedComponent("repeat_filings_30d"), 1),
      mean_alpha: round(weightedComponent("alpha")),
      alpha_usable: indexed.some((s) => s.components.alpha_usable),
      clusters: indexed.filter((s) => s.components.cluster).length,
      priced_count: indexed.length,
      unpriced_count: unpriced,
      // Ledger eligibility gates on this: a name with no priced signal is not bookable, whatever
      // its `priced_since` drift says.
      priced: indexed.length > 0
    });
  }

  return {
    ticker: issuer.ticker,
    name: issuer.name,
    sector: issuer.sector,
    aix,
    tier: tierFor(aix),
    direction,
    confidence: round(confidence),
    consensus_gap: consensusGap,
    signal_count: signals.length,
    eligible_count: indexed.length,
    unpriced_count: unpriced,
    lenses: [...new Set(scored.map((s) => s.signal.lens))],
    priced_since: pricedSince,
    components,
    reasons: buildReasons({
      dominant, actors, crowding: crowdingValue, pricedSince, lensCompleteness, freshness, scored, live, unpriced, components
    }),
    methodology_version: version
  };
}

function startPrice(dominant) {
  const oldest = dominant.at(-1);
  return oldest ? Math.min(...dominant.map((s) => s.signal.price_at_disclosure)) : 0;
}

function buildReasons({
  dominant, actors, crowding, pricedSince, lensCompleteness, freshness, scored, live = false, unpriced = 0, components = {}
}) {
  const reasons = [];
  if (live) {
    reasons.push(`${scored.length - unpriced} of ${scored.length} signals priced; ${unpriced} unpriced signal(s) excluded from AIX`);
    if (!scored.length) reasons.push("no eligible signal in three half-lives");
    else if (!scored.length - unpriced) reasons.push("no priced signal — AIX stays 0 until a close exists");
    if (scored.length - unpriced) {
      reasons.push(`weighted derived strength ${components.derived_strength} over ${components.priced_count} priced signal(s)`);
      reasons.push(
        `crowding ${components.crowding} from a ${components.drift_ratio}× expected drift and ` +
        `${components.repeat_filings_30d} same-direction filing(s) in ${AIX2.repeatWindowDays} days`
      );
      reasons.push(
        components.alpha_usable
          ? `actor alpha ${components.mean_alpha} from measured 20-day cohorts`
          : `actor alpha ${components.mean_alpha} held near the role prior — thin until ${AIX2.alphaUsableCohorts} cohorts`
      );
      if (components.clusters) reasons.push(`${components.clusters} open-market purchase cluster(s) at strength floor ${AIX2.clusterStrengthFloor}`);
    }
  }
  if (actors.size >= 2) {
    const orgs = new Set(dominant.filter((s) => s.actor?.org).map((s) => s.actor.org));
    reasons.push(`${actors.size} independent actors${orgs.size ? ` (${[...orgs].slice(0, 2).join(", ")})` : ""} point the same way within ${CORROBORATION_WINDOW_DAYS} days`);
  }
  const primary = scored.filter((s) => effectiveProvenance(s.signal) >= 0.85).length;
  if (primary) reasons.push(`${primary} primary-source ${primary === 1 ? "filing" : "filings"} back the read`);
  const avgLag = dominant.length ? dominant.reduce((n, s) => n + s.lagDays, 0) / dominant.length : 0;
  if (avgLag >= 14) reasons.push(`average disclosure lag ${Math.round(avgLag)}d — the market learned late`);
  if (Math.abs(pricedSince) >= 0.01) {
    reasons.push(`price already ${pricedSince > 0 ? "+" : ""}${(pricedSince * 100).toFixed(1)}% in the signal's direction since first disclosure`);
  }
  if (crowding >= 0.55) reasons.push(`crowded: ${Math.round(crowding * 100)}% of this read is already public`);
  if (lensCompleteness < 0.67) reasons.push(`single-angle evidence (${Math.round(lensCompleteness * 3)}/3 lenses)`);
  if (freshness < 0.4) reasons.push(`newest signal is fading (freshness ${freshness.toFixed(2)})`);
  if (!reasons.length) reasons.push("thin, fresh evidence — monitor before acting");
  return reasons;
}

export function rankIssuers(rows, actors, now = new Date(), options = {}) {
  const actorById = new Map(actors.map((a) => [a.id, a]));
  return rows
    .map(({ issuer, signals }) => ({
      issuer,
      score: scoreIssuer(issuer, signals, now, issuer.price_now ?? issuer.price, actorById, options)
    }))
    .sort((a, b) => b.score.aix - a.score.aix || b.score.components.freshness - a.score.components.freshness);
}
