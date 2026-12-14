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
const swapShort = (book, oi) => {
  const share = netShare(book?.long, book?.short, oi);
  return share == null ? null : -share;
};

/** Positive means managed money holds a net long book. */
const moneyLong = (book, oi) => netShare(book?.long, book?.short, oi);

/**
 * Classify one report against its histories. `histories` maps `swap` and `m_money` to stored rows.
 * Returns `{ facts, held }`; each fact carries its kind, share, percentile and ratio.
 */
export function classifyCohort({ row, histories = {}, priorOi = null }) {
  const facts = [];
  let held = 0;

  const legs = [
    { category: "swap", kind: "dealer_net_short_extreme", share: swapShort(side(row, "swap"), row.oi) },
    { category: "m_money", kind: "managed_money_net_long_extreme", share: moneyLong(side(row, "m_money"), row.oi) }
  ];

  for (const leg of legs) {
    if (leg.share == null) continue;
    const shares = (histories[leg.category] ?? [])
      .map((past) => (leg.category === "swap" ? swapShort(past, past.oi) : moneyLong(past, past.oi)))
      .filter((value) => value != null);
    if (shares.length < COT_MIN_OBSERVATIONS) { held += 1; continue; }
    const line = percentile(shares, COT_PERCENTILE);
    if (!(line > 0) || leg.share < line) continue;
    facts.push({ kind: leg.kind, share: leg.share, percentile: line, ratio: leg.share / line });
  }

  if (priorOi) {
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
