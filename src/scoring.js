// Pure scoring. No I/O, no clock reads: callers pass `now`.

import {
  KINDS, WEIGHTS, CORROBORATION_WINDOW_DAYS, MAX_INDEX_AGE_HALFLIVES, TIERS, METHODOLOGY_VERSION
} from "./config.js";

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

export function tierFor(aix) {
  return TIERS.find((t) => aix >= t.min)?.id ?? "ambient";
}

export function directionSign(direction) {
  return direction === "bearish" ? -1 : 1;
}

/** Score one signal. Returns { weight, quality, recency, lagDays, lagValue, realized, edgeRemaining, eligible }. */
export function scoreSignal(signal, actor, now, priceNow) {
  const t = asDate(now);
  const observed = asDate(signal.observed_at);
  const informed = asDate(signal.informed_at);
  const halfLife = KINDS[signal.kind].halfLife;

  const ageDays = Math.max(0, daysBetween(observed, t));
  const lagDays = Math.max(0, daysBetween(informed, observed));
  const reliability = actor ? WEIGHTS.reliabilityFloor + WEIGHTS.reliabilitySpan * actor.alpha : WEIGHTS.structuralReliability;

  const quality = (signal.strength / 5) * signal.provenance_quality * reliability;
  const recency = 0.5 ** (ageDays / halfLife);
  const lagValue = clamp(Math.log1p(lagDays) / Math.log1p(WEIGHTS.lagSaturationDays), 0, 1);

  const expected = KINDS[signal.kind].expected;
  // Ticket 06 owns prices; an issuer or signal at zero has no entry price yet. Stay finite and
  // neutral instead of dividing by zero, so an unpriced live signal still renders.
  const priced = priceNow > 0 && signal.price_at_disclosure > 0;
  const realized = priced ? directionSign(signal.direction) * (priceNow / signal.price_at_disclosure - 1) : 0;
  const edgeRemaining = priced ? clamp(1 - realized / expected, 0, 1) : 0.5;

  return {
    weight: quality * recency * (WEIGHTS.lagFloor + WEIGHTS.lagSpan * lagValue),
    quality,
    recency,
    lagDays,
    lagValue,
    realized,
    edgeRemaining,
    eligible: ageDays <= halfLife * MAX_INDEX_AGE_HALFLIVES,
    ageDays
  };
}

export function scoreIssuer(issuer, signals, now, priceNow, actorById) {
  const t = asDate(now);
  const scored = signals
    .map((s) => ({ signal: s, actor: s.actor_id ? actorById.get(s.actor_id) : null, ...scoreSignal(s, s.actor_id ? actorById.get(s.actor_id) : null, t, priceNow) }))
    .filter((s) => s.eligible)
    .sort((a, b) => b.weight - a.weight);

  const bull = scored.filter((s) => s.signal.direction === "bullish");
  const bear = scored.filter((s) => s.signal.direction === "bearish");
  const bullSum = bull.reduce((n, s) => n + s.weight, 0);
  const bearSum = bear.reduce((n, s) => n + s.weight, 0);
  const dominant = bullSum >= bearSum ? bull : bear;
  const direction = dominant.length === 0 ? "neutral" : bullSum >= bearSum ? "bullish" : "bearish";

  const top = dominant.slice(0, 3);
  const conviction = top.reduce((n, s) => n + s.weight, 0);
  const newest = scored[0];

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
    const pool = dominant.length ? dominant : scored;
    const total = pool.reduce((n, s) => n + s.weight, 0);
    if (!total) return key === "edgeRemaining" ? 0.5 : 0;
    return pool.reduce((n, s) => n + s.weight * s[key], 0) / total;
  };
  const crowdingValue = weightedMeanFromSignals(dominant.length ? dominant : scored, "signal", "crowding");
  const edge = dominant.length ? weightedMean("edgeRemaining") : 0.5;
  const lensCompleteness = new Set(scored.map((s) => s.signal.lens)).size / 3;
  const meanProvenance = scored.length ? scored.reduce((n, s) => n + s.signal.provenance_quality, 0) / scored.length : 0;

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
  const pricedSince = issuer && startPrice(dominant)
    ? round(directionSign(direction) * (priceNow / startPrice(dominant) - 1), 4)
    : 0;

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
    eligible_count: scored.length,
    lenses: [...new Set(scored.map((s) => s.signal.lens))],
    priced_since: pricedSince,
    components: {
      conviction: round(conviction),
      crowding: round(crowdingValue),
      edge: round(edge),
      corroboration_bonus: round(corroborationBonus),
      corroborating_actors: actors.size,
      freshness: round(freshness),
      lag_days: round(weightedMean("lagDays"), 1),
      lens_completeness: round(lensCompleteness),
      mean_provenance: round(meanProvenance),
      confidence: round(confidence)
    },
    reasons: buildReasons({ dominant, actors, crowding: crowdingValue, pricedSince, lensCompleteness, freshness, scored }),
    methodology_version: METHODOLOGY_VERSION
  };
}

function weightedMeanFromSignals(rows, rowKey, field) {
  const total = rows.reduce((n, s) => n + s.weight, 0);
  if (!total) return 0;
  return rows.reduce((n, s) => n + s.weight * (s[rowKey]?.[field] ?? 0), 0) / total;
}

function startPrice(dominant) {
  const oldest = dominant.at(-1);
  return oldest ? Math.min(...dominant.map((s) => s.signal.price_at_disclosure)) : 0;
}

function buildReasons({ dominant, actors, crowding, pricedSince, lensCompleteness, freshness, scored }) {
  const reasons = [];
  if (actors.size >= 2) {
    const orgs = new Set(dominant.filter((s) => s.actor?.org).map((s) => s.actor.org));
    reasons.push(`${actors.size} independent actors${orgs.size ? ` (${[...orgs].slice(0, 2).join(", ")})` : ""} point the same way within ${CORROBORATION_WINDOW_DAYS} days`);
  }
  const primary = scored.filter((s) => s.signal.provenance_quality >= 0.85).length;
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

export function rankIssuers(rows, actors, now = new Date()) {
  const actorById = new Map(actors.map((a) => [a.id, a]));
  return rows
    .map(({ issuer, signals }) => ({ issuer, score: scoreIssuer(issuer, signals, now, issuer.price, actorById) }))
    .sort((a, b) => b.score.aix - a.score.aix || b.score.components.freshness - a.score.components.freshness);
}
