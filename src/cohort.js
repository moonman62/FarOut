// The cohort arithmetic, I/O-free. A cohort read is a share of open interest, never a contract count:
// 100,000 contracts is a crowded book on a small market and a rounding error on a large one.
//
// Percentiles over a stored window are what make a threshold empirical. The window and the floor live
// in config, so a reader can see the assumption instead of inferring it from a magic number.

/** Signed net position as a percentage of open interest. Negative means net short. */
export function netShare(long, short, oi) {
  const paper = Number(oi);
  const book = Number(long) - Number(short);
  if (!Number.isFinite(paper) || paper <= 0 || !Number.isFinite(book)) return null;
  return (book / paper) * 100;
}

/**
 * A linear-interpolated percentile of `values` (0–1). Sorts a copy, so the caller's order survives.
 * An empty set is a bug in the caller, not a zero.
 */
export function percentile(values, p) {
  const sorted = [...values].map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) throw new Error("A percentile needs at least one value.");
  if (!(p >= 0 && p <= 1)) throw new Error(`A percentile needs p between 0 and 1, got ${p}.`);
  const rank = p * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

/** How far open interest has risen against a prior reading, as a multiple of the surge threshold. */
export function surgeRatio(current, prior, base) {
  const now = Number(current);
  const then = Number(prior);
  if (!Number.isFinite(now) || !Number.isFinite(then) || then <= 0) return null;
  if (!(now >= Number(base))) return null;
  return (now - then) / then;
}
