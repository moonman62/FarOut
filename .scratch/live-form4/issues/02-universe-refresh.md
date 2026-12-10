# 02: Universe refresh

**What to build:** A refresh command that turns the committed ticker list plus the watchlist into CIK-keyed universe rows using the official exchange ticker file. Tickers are data; CIKs are identity. Delisted names stop receiving prices without losing history.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A committed ticker file of roughly 500 liquid names exists and is versioned.
- [ ] The refresh command resolves tickers to CIKs, reports unmatched tickers and keeps CIK as the join key.
- [ ] The watchlist is always folded into the universe even when outside the committed list.
- [ ] Names that disappear from the exchange file are marked delisted and excluded from price fetches.
- [ ] The desk shows universe counts and the last refresh time.
- [ ] A dry run validates the file without writing.
