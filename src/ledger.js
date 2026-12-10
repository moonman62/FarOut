// Pure paper-ledger maths. No I/O, no clock: the caller passes rows, closes and days.
//
// The rules are pre-registered in ADR-0006 and reach this module as constants. Two books, top ten
// eligible names at AIX ≥ 58, equal weight, 15 bps round trip, direction sign on the issuer leg,
// excess against a benchmark. Every function is deterministic so a test can hold a worked example
// still while the database moves underneath.

import { LEDGER, SUCCESS_READ } from "./config.js";
import { directionSign } from "./scoring.js";

const isFinitePositive = (value) => Number.isFinite(Number(value)) && Number(value) > 0;

/** The side a direction belongs to, or null for a neutral read. */
export function sideFor(direction) {
  if (direction === "bullish") return "long";
  if (direction === "bearish") return "short";
  return null;
}

/** A rank row is book-eligible when it points the side's way, clears the floor and was priced. */
export function isEligible(rank, side) {
  const wanted = side === "long" ? "bullish" : "bearish";
  return rank?.direction === wanted
    && Number(rank.aix) >= LEDGER.minAix
    && Boolean(rank.components?.priced);
}

/**
 * The day's book: the strongest eligible names, taken in AIX then freshness order. Fewer than ten
 * is a book; the caller records what it got. Equal weight falls out of the book length.
 */
export function pickBook(ranked, side, size = LEDGER.bookSize) {
  return ranked
    .filter((rank) => isEligible(rank, side))
    .sort((a, b) => Number(b.aix) - Number(a.aix) || Number(b.components?.freshness ?? 0) - Number(a.components?.freshness ?? 0))
    .slice(0, size);
}

/** Notional carried by one equal-weight slot; never compounded. */
export function bookNotional(notional, count) {
  return count > 0 ? notional / count : 0;
}

/** Direction-neutral then direction-signed raw return, or null without both closes. */
export function signedReturn(direction, entryClose, exitClose) {
  if (!isFinitePositive(entryClose) || !isFinitePositive(exitClose)) return null;
  return directionSign(direction) * (Number(exitClose) / Number(entryClose) - 1);
}

/** The held return after the flat round-trip cost. */
export function netReturn({ direction, entryClose, exitClose, costRate = LEDGER.costRate }) {
  const gross = signedReturn(direction, entryClose, exitClose);
  return gross == null ? null : gross - costRate;
}

/** Direction-signed issuer net return minus the benchmark return. */
export function excessReturn(net, benchmarkReturn) {
  if (net == null || benchmarkReturn == null || !Number.isFinite(Number(benchmarkReturn))) return null;
  return net - Number(benchmarkReturn);
}

/** A hit is strictly positive excess after costs. */
export function hit(excess) {
  return excess != null && Number(excess) > 0;
}

export function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Fractional rank with ties averaged, 1-based. */
function ranks(values) {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const out = new Array(values.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].value === order[i].value) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k].index] = rank;
    i = j + 1;
  }
  return out;
}

/**
 * Information coefficient: Spearman rank correlation of AIX against forward excess, or null when
 * the sample is under two pairs or either side has no spread. Overlapping cohorts make pairs
 * correlated, so the caller always reports `n` beside it.
 */
export function informationCoefficient(pairs) {
  const usable = (pairs ?? []).filter((pair) => Number.isFinite(Number(pair.aix)) && Number.isFinite(Number(pair.excess)));
  if (usable.length < 2) return null;
  const aix = ranks(usable.map((pair) => Number(pair.aix)));
  const excess = ranks(usable.map((pair) => Number(pair.excess)));
  const aixMean = mean(aix);
  const excessMean = mean(excess);
  let covariance = 0;
  let aixVariance = 0;
  let excessVariance = 0;
  for (let i = 0; i < usable.length; i++) {
    const a = aix[i] - aixMean;
    const e = excess[i] - excessMean;
    covariance += a * e;
    aixVariance += a * a;
    excessVariance += e * e;
  }
  if (!aixVariance || !excessVariance) return null;
  return covariance / Math.sqrt(aixVariance * excessVariance);
}

/** Deepest peak-to-trough fall of an equity curve, as a fraction of the peak. */
export function maxDrawdown(equity) {
  let peak = -Infinity;
  let deepest = 0;
  for (const value of equity ?? []) {
    if (!Number.isFinite(Number(value))) continue;
    peak = Math.max(peak, Number(value));
    if (peak > 0) deepest = Math.max(deepest, (peak - Number(value)) / peak);
  }
  return deepest;
}

/** Direction sign applied to a signal's return: long pays when the price rises. */
export function cohortNetReturn(direction, entryClose, exitClose, costRate = LEDGER.costRate) {
  return netReturn({ direction, entryClose, exitClose, costRate });
}

/**
 * The mechanical verdict against the pre-registered ADR-0006 thresholds.
 *
 * `sessions` is the number of recorded ledger trading days. Nothing is adjustable here: a missed
 * threshold is a fail, a missing IC is a fail (never a zero), and the kill clock reads 120.
 *
 * @param {{cohorts?: object, books?: object}} metrics The engine's raw ledger metrics.
 * @param {{sessions: number, thresholds?: typeof SUCCESS_READ}} options
 */
export function successRead(metrics, { sessions, thresholds = SUCCESS_READ } = {}) {
  const five = metrics?.cohorts?.[5] ?? {};
  const longBook = metrics?.books?.long ?? {};
  const value = (n) => (Number.isFinite(Number(n)) ? Number(n) : null);

  const checks = [
    { id: "cohorts", label: `Closed 5-day cohorts ≥ ${thresholds.minCohorts}`, pass: value(five.n) != null && value(five.n) >= thresholds.minCohorts, value: value(five.n) },
    { id: "mean_excess", label: "Mean 5-day excess > 0 after costs", pass: value(five.mean_excess) != null && value(five.mean_excess) > 0, value: value(five.mean_excess) },
    { id: "hit_rate", label: `Hit rate ≥ ${thresholds.minHit * 100}%`, pass: value(five.hit_rate) != null && value(five.hit_rate) >= thresholds.minHit, value: value(five.hit_rate) },
    { id: "ic", label: `IC ≥ ${thresholds.minIc}`, pass: value(five.ic) != null && value(five.ic) >= thresholds.minIc, value: value(five.ic) },
    { id: "portfolio", label: "Long book mean excess > 0", pass: value(longBook.mean_excess) != null && value(longBook.mean_excess) > 0, value: value(longBook.mean_excess) }
  ];

  const due = sessions >= thresholds.sessions;
  const status = due ? (checks.every((check) => check.pass) ? "pass" : "fail") : "not_due";
  return {
    sessions,
    status,
    verdict: status === "pass" ? "keep" : status === "fail" ? "retire the thesis" : "too early to read",
    kill: sessions >= thresholds.killSessions ? (status === "pass" ? "keep" : "kill") : "running",
    due_in: Math.max(0, thresholds.sessions - sessions),
    kill_in: Math.max(0, thresholds.killSessions - sessions),
    checks,
    thresholds: {
      sessions: thresholds.sessions,
      kill_sessions: thresholds.killSessions,
      min_cohorts: thresholds.minCohorts,
      min_hit_rate: thresholds.minHit,
      min_ic: thresholds.minIc
    }
  };
}
