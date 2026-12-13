// SEC shares-outstanding float proxy.
//
// The 0.5% short-interest float gate needs a denominator, but the desk has no paid float feed. SEC
// `dei:EntityCommonStockSharesOutstanding` is the cover-page share count filed with the latest
// periodic report (10-Q/10-K). It is a proxy, not a true free float: it counts restricted and
// insider shares too, so a real float is at or below it and a clearing gate is conservative in the
// wrong direction. The signal names the proxy so a reader can see which denominator fired.
//
// The concept is per CIK, paced through the SEC transport and cached on the issuer with a fetched
// date. A missing or malformed concept leaves the float unknown (0 in the schema, null to the gate)
// and does not set the date, so the next `pnpm floats` retries it. A name refreshed inside 30 days
// is skipped, which also makes an interrupted run resumable.

import { upsertIssuerStub } from "./repo.js";

export const FLOAT_PROXY_TAG = "dei:EntityCommonStockSharesOutstanding";
export const FLOAT_PROXY_LABEL = "SEC shares-outstanding float proxy";
export const FLOAT_REFRESH_DAYS = 30;

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The newest usable observation in a company-concept body, or null. A count must be finite and
 * positive: `0` is "no shares reported", not a denominator. The latest `end` wins; the filing date
 * breaks a tie.
 */
export function parseSharesOutstanding(body) {
  const rows = body?.units?.shares;
  if (!Array.isArray(rows)) return null;
  let best = null;
  for (const row of rows) {
    const shares = Number(row?.val);
    const asOf = String(row?.end ?? "");
    if (!Number.isFinite(shares) || shares <= 0 || !ISO_DAY.test(asOf)) continue;
    const filed = String(row?.filed ?? "");
    if (
      !best
      || asOf > best.as_of
      || (asOf === best.as_of && filed > best.filed)
    ) {
      best = { shares, as_of: asOf, filed };
    }
  }
  return best;
}

/**
 * Active universe names whose proxy is missing or older than the refresh window. A real float with
 * no date is stale too: the date is the cache's only age.
 */
export function staleFloatTargets(db, { now = new Date(), refreshDays = FLOAT_REFRESH_DAYS } = {}) {
  const cutoff = new Date(now.getTime() - refreshDays * DAY_MS).toISOString();
  return db.prepare(`
    SELECT u.cik, u.ticker, u.name
    FROM universe u
    LEFT JOIN issuers i ON i.ticker = u.ticker
    WHERE u.delisted_at IS NULL
      AND (i.ticker IS NULL OR i.float_shares <= 0 OR i.float_fetched_at IS NULL OR i.float_fetched_at < ?)
    ORDER BY u.ticker`).all(cutoff);
}

/**
 * Refresh stale proxies in ticker order, at most `limit` this pass. The transport owns pacing.
 * Missing, malformed and failed reads stay unknown and un-dated, so the next run retries them; only
 * a real observation stamps the cache. The report is the command's summary.
 */
export async function refreshFloats(
  db,
  { transport, now = new Date(), refreshDays = FLOAT_REFRESH_DAYS, limit = null } = {}
) {
  if (typeof transport?.companyConcept !== "function") {
    throw new Error("The float refresh needs a transport with companyConcept().");
  }
  const targets = staleFloatTargets(db, { now, refreshDays });
  const selected = Number.isInteger(limit) && limit > 0 ? targets.slice(0, limit) : targets;
  const fetchedAt = now.toISOString();
  const report = {
    requested: selected.length,
    deferred: targets.length - selected.length,
    fetched: 0,
    missing: 0,
    malformed: 0,
    failed: 0,
    results: []
  };

  for (const entry of selected) {
    try {
      const body = await transport.companyConcept(entry.cik);
      if (body == null) {
        report.missing += 1;
        report.results.push({ ticker: entry.ticker, state: "missing" });
        continue;
      }
      const parsed = parseSharesOutstanding(body);
      if (!parsed) {
        report.malformed += 1;
        report.results.push({ ticker: entry.ticker, state: "malformed" });
        continue;
      }
      upsertIssuerStub(db, {
        ticker: entry.ticker,
        name: entry.name,
        cik: entry.cik,
        floatShares: parsed.shares,
        floatFetchedAt: fetchedAt
      });
      report.fetched += 1;
      report.results.push({ ticker: entry.ticker, state: "fetched", shares: parsed.shares, as_of: parsed.as_of });
    } catch (err) {
      report.failed += 1;
      report.results.push({ ticker: entry.ticker, state: "failed", error: err.message });
    }
  }
  return report;
}

