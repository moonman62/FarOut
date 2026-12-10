# 06: Daily price cache and unpriced days

**What to build:** A cached daily price source on the Yahoo chart transport: raw close, adjusted close and corporate-action events, fetched once per trading day with split-adjusted share counts. A missing bar records an unpriced day instead of a guess.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] The price transport fetches one daily bar file per ticker with a browser User-Agent and paced requests.
- [ ] Bars persist raw open/high/low/close, adjusted close and events with a retrieval timestamp.
- [ ] A second fetch for the same day is idempotent and reuses the cache.
- [ ] Returns and ledger values use raw close with split-adjusted share counts; adjusted and raw are never mixed in one figure.
- [ ] A failed or absent bar marks the day unpriced and is visible; it is not filled with the previous close.
- [ ] Delisted tickers stop fetching without losing stored bars.
- [ ] The desk shows price freshness and a count of unpriced days.
