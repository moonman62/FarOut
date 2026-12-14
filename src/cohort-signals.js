// The cohort classifier, I/O-free. A category's net share is compared with the same category's own
// trailing history, so the threshold is whatever that market has actually done, not a number typed for
// it. Under the observation floor a share is stored and held: a percentile of twelve weeks is noise.
//
// Two kinds read the same report from opposite sides — dealers hedging a short book, managed money
// carrying the long — and the surge reads the paper stack itself.

import { COI_MIN_BASE, COI_SURGE_RATIO, COT_MIN_OBSERVATIONS, COT_PERCENTILE, COT_RATIO_TIERS } from "./config.js";
import { netShare, percentile, surgeRatio } from "./cohort.js";

/** A report row carries `categories`; a stored history row carries the categories itself. */
const side = (row, category) => (row.categories ?? row)[category] ?? null;

// A history row is the category book itself, so the helpers take a book and its open interest.

/** Positive means dealers hold a net short book. */
export const swapShort = (book, oi) => {
  const share = netShare(book?.long, book?.short, oi);
  return share == null ? null : -share;
};

/** Positive means managed money holds a net long book. */
export const moneyLong = (book, oi) => netShare(book?.long, book?.short, oi);

/**
 * Classify one report against its histories. `histories` maps `swap` and `m_money` to stored rows.
 * Returns `{ facts, held }`; each fact carries its kind, share, percentile and ratio.
 */
export function classifyCohort({ row, histories = {}, priorOi = null }) {
  const facts = [];
  let held = 0;

  const legs = [
    { category: "swap", kind: "dealer_net_short_extreme", share: swapShort, history: swapShort },
    { category: "m_money", kind: "managed_money_net_long_extreme", share: moneyLong, history: moneyLong }
  ];

  for (const leg of legs) {
    const share = leg.share(side(row, leg.category), row.oi);
    if (share == null) continue;
    const shares = (histories[leg.category] ?? []).map((past) => leg.history(past, past.oi)).filter((value) => value != null);
    if (shares.length < COT_MIN_OBSERVATIONS) { held += 1; continue; }
    const baseline = percentile(shares, COT_PERCENTILE);
    if (!(baseline > 0) || share < baseline) continue;
    facts.push({ kind: leg.kind, share, percentile: baseline, ratio: share / baseline });
  }

  // The surge obeys the same floor: a percentage over four weeks says nothing on a short sample.
  const observed = Math.max((histories.swap ?? []).length, (histories.m_money ?? []).length);
  if (priorOi && observed >= COT_MIN_OBSERVATIONS) {
    const surge = surgeRatio(row.oi, priorOi.oi, COI_MIN_BASE);
    if (surge != null && surge >= COI_SURGE_RATIO) {
      facts.push({ kind: "open_interest_surge", ratio: surge / COI_SURGE_RATIO, surge });
    }
  }

  for (const fact of facts) {
    fact.strength = Math.min(5, 1 + COT_RATIO_TIERS.filter((edge) => fact.ratio >= edge).length);
  }
  return { facts, held };
}
