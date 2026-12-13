// Yahoo daily price transport and cache.
//
// One chart file per ticker per requested day, paced and cached in price_bars. Raw open/high/low/
// close, adjusted close and corporate-action events are persisted with the retrieval timestamp.
// A failed or absent bar is recorded in price_unpriced_days and never filled with an older close.
// Historical windows (the calibration backfill) are requested as explicit period chunks under the
// one-year chart range and their coverage is remembered so a resume does not refetch them.
// Yahoo is unofficial and keyless: we identify as a browser, pace our own calls and retry 429/5xx
// with exponential backoff. Tests inject a fake transport, never the network.

import { BACKFILL_PRICE_CHUNK_DAYS, BENCHMARK_SYMBOLS, YAHOO_MAX_RANGE_DAYS } from "./config.js";
import { transaction } from "./db.js";
import {
  clearUnpricedDay,
  getPriceBar,
  getUnpricedDay,
  ledgerOpenSymbols,
  priceRangeCovering,
  rawClose,
  recordPriceRange,
  recordUnpricedDay,
  splitFactor,
  universeCounts,
  universeForPricing,
  upsertPriceBar
} from "./repo.js";

export const YAHOO_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 FarOut/0.2";
export const YAHOO_CHART_BASE = "https://query1.finance.yahoo.com/v8/finance/chart";
export const PRICE_PACE_MS = 1_000;
export const PRICE_RANGE = "1y";
export const PRICE_RETRIES = 3;
export const PRICE_TIMEOUT_MS = 20_000;

const DAY_MS = 86_400_000;
const isoDay = (epochSeconds) => new Date(Number(epochSeconds) * 1_000).toISOString().slice(0, 10);
const finite = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
const asDay = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

export const PRICE_HISTORY_CHUNK_DAYS = BACKFILL_PRICE_CHUNK_DAYS;

/**
 * Split an inclusive day range into consecutive chunks no wider than `chunkDays` (and never wider
 * than Yahoo's one-year `range` behaviour). Yahoo cannot serve a `range` older than a year, so a
 * twelve-month backfill always asks with explicit `period1`/`period2` bounds.
 */
export function chunkRange(from, to, chunkDays = PRICE_HISTORY_CHUNK_DAYS) {
  const start = asDay(from);
  const end = asDay(to);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return [];
  const width = Math.max(1, Math.min(Number(chunkDays) || PRICE_HISTORY_CHUNK_DAYS, YAHOO_MAX_RANGE_DAYS));
  const chunks = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, width)) {
    chunks.push({ from: cursor, to: addDays(cursor, width - 1) > end ? end : addDays(cursor, width - 1) });
  }
  return chunks;
}

/** The chart URL: `range=1y` by default, or explicit periods for a historical span. */
export function yahooChartUrl(ticker, { from, to } = {}) {
  const symbol = encodeURIComponent(String(ticker).toUpperCase());
  const base = `${YAHOO_CHART_BASE}/${symbol}`;
  if (!from || !to) return `${base}?range=${PRICE_RANGE}&interval=1d&events=div,split`;
  const period1 = Math.floor(Date.parse(`${asDay(from)}T00:00:00Z`) / 1_000);
  const period2 = Math.floor(Date.parse(`${asDay(to)}T00:00:00Z`) / 1_000) + 86_400;
  return `${base}?period1=${period1}&period2=${period2}&interval=1d&events=div,split`;
}

/**
 * Normalize a Yahoo v8 chart payload. Bars with no usable close are dropped; that is what makes
 * an absent share price an unpriced day rather than a zero. 404/error payloads map to a reason.
 */
export function parseChart(body) {
  const chart = body?.chart;
  if (!chart || chart.error) return { ok: false, reason: "not_found" };
  const result = Array.isArray(chart.result) ? chart.result[0] : null;
  if (!result) return { ok: false, reason: "not_found" };

  const stamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = result.indicators?.quote?.[0] ?? {};
  const adjusted = result.indicators?.adjclose?.[0]?.adjclose ?? [];
  const bars = [];

  for (let i = 0; i < stamps.length; i++) {
    const close = finite(quote.close?.[i]);
    if (close == null || !Number.isFinite(Number(stamps[i]))) continue;
    bars.push({
      d: isoDay(stamps[i]),
      open: finite(quote.open?.[i]),
      high: finite(quote.high?.[i]),
      low: finite(quote.low?.[i]),
      close,
      adjclose: finite(adjusted[i]),
      volume: finite(quote.volume?.[i])
    });
  }

  const events = [];
  for (const [key, event] of Object.entries(result.events?.splits ?? {})) {
    const numerator = finite(event?.numerator);
    const denominator = finite(event?.denominator);
    if (numerator == null || denominator == null || !event?.date) continue;
    events.push({ type: "split", d: isoDay(event.date ?? key), numerator, denominator, splitRatio: event.splitRatio ?? `${numerator}:${denominator}` });
  }
  for (const [key, event] of Object.entries(result.events?.dividends ?? {})) {
    const amount = finite(event?.amount);
    if (amount == null || !event?.date) continue;
    events.push({ type: "dividend", d: isoDay(event.date ?? key), amount });
  }

  if (!bars.length) return { ok: false, reason: "absent_bar" };
  bars.sort((a, b) => a.d.localeCompare(b.d));
  events.sort((a, b) => a.d.localeCompare(b.d));
  return { ok: true, bars, events };
}

/**
 * Narrow transport: `getDailyBars(ticker)`. One request per call, at most one per pace window.
 * Injectable fetch/clock/sleep so the suite stays offline and instant.
 */
export function createYahooTransport({
  fetchImpl = fetch,
  userAgent = YAHOO_BROWSER_USER_AGENT,
  paceMs = PRICE_PACE_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs = () => Date.now(),
  retries = PRICE_RETRIES,
  timeoutMs = PRICE_TIMEOUT_MS
} = {}) {
  let lastAt = null;

  const wait = async () => {
    const delay = lastAt == null ? 0 : paceMs - (nowMs() - lastAt);
    lastAt = nowMs();
    await sleep(Math.max(0, delay));
  };

  const backoff = (attempt) => sleep(paceMs * 2 ** attempt);

  return {
    async getDailyBars(ticker, { from, to } = {}) {
      await wait();
      let failure = "fetch_failed";
      for (let attempt = 0; attempt <= retries; attempt++) {
        let res;
        try {
          res = await fetchImpl(yahooChartUrl(ticker, { from, to }), {
            headers: {
              "User-Agent": userAgent,
              Accept: "application/json,text/plain,*/*",
              "Accept-Language": "en-US,en;q=0.9"
            },
            signal: AbortSignal.timeout(timeoutMs)
          });
        } catch (err) {
          failure = err?.message ?? "fetch_failed";
          if (attempt < retries) await backoff(attempt);
          continue;
        }
        if (res.status === 404) return { ok: false, reason: "not_found" };
        if (res.status === 429 || res.status >= 500) {
          failure = `http_${res.status}`;
          if (attempt < retries) await backoff(attempt);
          continue;
        }
        if (!res.ok) throw new Error(`Yahoo chart returned HTTP ${res.status}.`);
        return parseChart(await res.json());
      }
      return { ok: false, reason: "fetch_failed", error: failure };
    }
  };
}

export function isTradingDay(day) {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

/** Persist one fetched file, attaching each event to the bar on or before its date. */
function persistFile(db, ticker, result, now) {
  const taken = new Set(result.bars.map((bar) => bar.d));
  const buckets = new Map(result.bars.map((bar) => [bar.d, []]));
  for (const event of result.events) {
    // Prefer the event's own bar; otherwise the latest bar at or before it; otherwise the first.
    let target = taken.has(event.d) ? event.d : null;
    if (!target) {
      for (const bar of result.bars) if (bar.d <= event.d) target = bar.d;
    }
    target ??= result.bars[0].d;
    buckets.get(target)?.push(event);
  }
  transaction(db, () => {
    for (const bar of result.bars) {
      upsertPriceBar(db, {
        ...bar,
        ticker,
        events: buckets.get(bar.d) ?? [],
        source: "yahoo",
        retrieved_at: now.toISOString()
      });
    }
  });
}

/**
 * Fetch (or reuse) one ticker's bar for one day.
 *
 * Returns `priced`, `cached`, `unpriced`, `cached_unpriced` or `non_trading_day`. A same-day
 * second call always reuses the first result, including a negative one.
 */
export async function fetchDailyPrice(db, ticker, day, { transport, now = new Date(), force = false } = {}) {
  if (!transport) throw new Error("fetchDailyPrice needs a price transport.");
  const symbol = String(ticker).toUpperCase();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`Day must be YYYY-MM-DD, got "${day}".`);
  if (!isTradingDay(day)) return { ticker: symbol, d: day, state: "non_trading_day" };

  if (!force) {
    const bar = getPriceBar(db, symbol, day);
    if (bar) return { ticker: symbol, d: day, state: "cached", bar };
    const unpriced = getUnpricedDay(db, symbol, day);
    if (unpriced) return { ticker: symbol, d: day, state: "cached_unpriced", reason: unpriced.reason };
  }

  let result;
  try {
    result = await transport.getDailyBars(symbol);
  } catch {
    result = { ok: false, reason: "fetch_failed" };
  }

  if (!result?.ok) {
    const reason = result?.reason ?? "fetch_failed";
    recordUnpricedDay(db, { ticker: symbol, d: day, reason, recorded_at: now.toISOString() });
    return { ticker: symbol, d: day, state: "unpriced", reason };
  }

  persistFile(db, symbol, result, now);
  const bar = getPriceBar(db, symbol, day);
  if (bar) {
    clearUnpricedDay(db, symbol, day);
    return { ticker: symbol, d: day, state: "priced", bar };
  }
  recordUnpricedDay(db, { ticker: symbol, d: day, reason: "absent_bar", recorded_at: now.toISOString() });
  return { ticker: symbol, d: day, state: "unpriced", reason: "absent_bar" };
}

/**
 * Ensure a historical window is cached, in chunks the provider can serve.
 *
 * Each chunk is requested with explicit periods and recorded as covered only when it succeeds, so
 * an interrupted backfill resumes without spending the provider's rate on the windows already
 * stored. A failed chunk leaves its dates absent rather than filled; the caller decides whether to
 * retry. Returns a report instead of throwing, like the daily path.
 */
export async function ensurePriceHistory(db, ticker, {
  from, to, transport, now = new Date(), chunkDays = PRICE_HISTORY_CHUNK_DAYS
} = {}) {
  if (!transport) throw new Error("ensurePriceHistory needs a price transport.");
  const symbol = String(ticker).toUpperCase();
  const report = { ticker: symbol, from: asDay(from), to: asDay(to), chunks: 0, fetched: 0, covered: 0, failed: 0, bars: 0 };

  for (const chunk of chunkRange(from, to, chunkDays)) {
    if (priceRangeCovering(db, symbol, chunk.from, chunk.to)) { report.covered += 1; continue; }
    report.chunks += 1;
    let result;
    try {
      result = await transport.getDailyBars(symbol, { from: chunk.from, to: chunk.to });
    } catch {
      result = { ok: false, reason: "fetch_failed" };
    }
    if (!result?.ok) { report.failed += 1; continue; }
    persistFile(db, symbol, { ...result, events: result.events ?? [] }, now);
    recordPriceRange(db, { ticker: symbol, from: chunk.from, to: chunk.to, retrieved_at: now.toISOString() });
    report.fetched += 1;
    report.bars += result.bars?.length ?? 0;
  }

  report.ok = report.failed === 0;
  return report;
}

/**
 * Price every active universe name for one day. Delisted names are skipped, never refetched,
 * and their stored bars stay untouched.
 */
export async function priceUniverse(db, { transport, day, now = new Date(), force = false } = {}) {
  const target = day ?? now.toISOString().slice(0, 10);
  const report = { d: target, requested: 0, priced: 0, cached: 0, unpriced: 0, skipped: universeCounts(db).delisted, results: [] };

  for (const row of universeForPricing(db)) {
    report.requested += 1;
    const result = await fetchDailyPrice(db, row.ticker, target, { transport, now, force });
    report.results.push({ ticker: row.ticker, state: result.state, reason: result.reason ?? null });
    if (result.state === "priced") report.priced += 1;
    else if (result.state === "cached") report.cached += 1;
    else if (result.state === "unpriced" || result.state === "cached_unpriced") report.unpriced += 1;
  }
  return report;
}

/**
 * Price the ledger's day: every active universe name, both benchmark legs (SPY and the sector
 * ETFs) and any ticker still held or pending, even a delisted one. `priceUniverse` alone would
 * leave the benchmarks unpriced, and a benchmark is not optional for excess return.
 */
export async function priceLedgerDay(db, { transport, day, now = new Date(), force = false } = {}) {
  if (!transport) throw new Error("priceLedgerDay needs a price transport.");
  const target = day ?? now.toISOString().slice(0, 10);
  const symbols = new Set([
    ...universeForPricing(db).map((row) => row.ticker),
    ...BENCHMARK_SYMBOLS,
    ...ledgerOpenSymbols(db)
  ]);
  const report = { d: target, requested: 0, priced: 0, cached: 0, unpriced: 0, benchmarks: 0, results: [] };

  for (const symbol of [...symbols].sort()) {
    report.requested += 1;
    if (BENCHMARK_SYMBOLS.includes(symbol)) report.benchmarks += 1;
    const result = await fetchDailyPrice(db, symbol, target, { transport, now, force });
    report.results.push({ symbol, state: result.state, reason: result.reason ?? null });
    if (result.state === "priced") report.priced += 1;
    else if (result.state === "cached") report.cached += 1;
    else if (result.state === "unpriced" || result.state === "cached_unpriced") report.unpriced += 1;
  }
  return report;
}

/**
 * Fill a live row's entry price from a cached trade-date close. A row without a `publication_date`
 * keeps its trade date (`informed_at`, else the observation day). A structural row is entered on
 * its publication day, not the settlement or report session it describes, so the cache lookup
 * prefers `publication_date` whenever the row carries one. The store may run before the price stage
 * has fetched the history; this pass runs after it, never invents a close and leaves a row without
 * a bar unpriced. Calibration rows are excluded: the backfill owns their historical bars, and a
 * later nightly must not quietly re-price evidence the calibration run called unpriced.
 * Returns the rows it priced so their alert days can be replayed.
 */
export function priceSignalsFromCache(db, { ticker = null } = {}) {
  const where = ticker ? "AND s.ticker = ?" : "";
  const priceDay = "CASE WHEN NULLIF(s.publication_date, '') IS NOT NULL THEN s.publication_date"
    + " ELSE COALESCE(s.informed_at, substr(s.observed_at, 1, 10)) END";
  const rows = db.prepare(`
    SELECT s.id, s.ticker, s.observed_at, s.publication_date, ${priceDay} AS price_day
    FROM signals s
    WHERE s.source = 'live' AND s.price_usd IS NULL AND COALESCE(s.calibration, 0) = 0 ${where}`)
    .all(...(ticker ? [String(ticker).toUpperCase()] : []));
  const priced = [];
  for (const row of rows) {
    const close = rawClose(db, row.ticker, String(row.price_day ?? "").slice(0, 10));
    if (close == null || !(close > 0)) continue;
    db.prepare(`UPDATE signals SET price_usd = ?, price_at_disclosure = ?, price_fallback = 1
      WHERE id = ? AND price_usd IS NULL`).run(close, close, row.id);
    // The expectation is keyed ticker/day and can be shared: a calibration row already unpriced on
    // that day keeps it visible even after this forward row is filled.
    const day = String(row.price_day ?? "").slice(0, 10);
    const stillUnpriced = db.prepare(`
      SELECT COUNT(*) AS n FROM signals
      WHERE ticker = ? AND CASE WHEN NULLIF(publication_date, '') IS NOT NULL THEN publication_date
        ELSE COALESCE(informed_at, substr(observed_at, 1, 10)) END = ?
        AND (price_usd IS NULL OR price_usd <= 0)`).get(String(row.ticker).toUpperCase(), day).n;
    if (!stillUnpriced) clearUnpricedDay(db, row.ticker, day);
    priced.push(row);
  }
  return priced;
}

/* --------------------------------------------------- ledger values and returns */
/** Share count on `to`, adjusted for splits strictly after `from`. */
export function splitAdjustedShares(db, { ticker, shares, from, to }) {
  return Number(shares) * splitFactor(db, ticker, from, to);
}

/** Position value in raw closes, with the split-adjusted share count. Null when unpriced. */
export function marketValue(db, { ticker, shares, from, at }) {
  const close = rawClose(db, ticker, at);
  if (close == null) return null;
  return splitAdjustedShares(db, { ticker, shares, from, to: at }) * close;
}

/** Direction-neutral return from raw closes, split-adjusted across the window. */
export function returnBetween(db, { ticker, from, to }) {
  if (!from || !to || to <= from) return null;
  const start = rawClose(db, ticker, from);
  const end = rawClose(db, ticker, to);
  if (start == null || end == null || start === 0) return null;
  return (end * splitFactor(db, ticker, from, to) - start) / start;
}
