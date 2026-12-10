# 06: Daily price cache and unpriced days

**What to build:** A cached daily price source on the Yahoo chart transport: raw close, adjusted close and corporate-action events, fetched once per trading day with split-adjusted share counts. A missing bar records an unpriced day instead of a guess.

**Blocked by:** 02

**Status:** done

- [x] The price transport fetches one daily bar file per ticker with a browser User-Agent and paced requests.
- [x] Bars persist raw open/high/low/close, adjusted close and events with a retrieval timestamp.
- [x] A second fetch for the same day is idempotent and reuses the cache.
- [x] Returns and ledger values use raw close with split-adjusted share counts; adjusted and raw are never mixed in one figure.
- [x] A failed or absent bar marks the day unpriced and is visible; it is not filled with the previous close.
- [x] Delisted tickers stop fetching without losing stored bars.
- [x] The desk shows price freshness and a count of unpriced days.

## Comments

Implementation: `src/prices.js` (paced browser-UA Yahoo transport, chart parser, cache orchestration, split maths), `price_bars` plus `price_unpriced_days` and repo SQL, `pnpm prices`, and a `prices` block on `GET /api/v1/meta` rendered in the rail. Signals gained `shares`, `price_usd`, `value_usd`, `price_fallback`; `storeFiling` fills a missing price from the cached raw close and flags it. The parser change is four carried fields only.

Covered by `test/prices.test.js` with a fake transport: UA/URL/pacing/429 backoff, persistence, same-day cache, absent bar, 404, failure continuation, split value versus raw return, delisting, meta/SPA visibility and signal value columns. Never a live network call. `pnpm test` and `pnpm smoke` pass.

Yahoo's range is `1y` so splits older than the day are in the file for adjustment; only the newest file's bars are persisted and each event is attached to the bar on or before its date. A weekend day is `non_trading_day` and is not counted unpriced.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

