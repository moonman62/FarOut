# 02: Universe refresh

**What to build:** A refresh command that turns the committed ticker list plus the watchlist into CIK-keyed universe rows using the official exchange ticker file. Tickers are data; CIKs are identity. Delisted names stop receiving prices without losing history.

**Blocked by:** 01

**Status:** done

- [x] A committed ticker file of roughly 500 liquid names exists and is versioned.
- [x] The refresh command resolves tickers to CIKs, reports unmatched tickers and keeps CIK as the join key.
- [x] The watchlist is always folded into the universe even when outside the committed list.
- [x] Names that disappear from the exchange file are marked delisted and excluded from price fetches.
- [x] The desk shows universe counts and the last refresh time.
- [x] A dry run validates the file without writing.

## Comments

2026-12-10 â€” Implemented on `ticket/02`. `data/universe.txt` is a 518-name S&P 500 + Nasdaq-100 snapshot
provenance-stamped in its header. `pnpm universe` / `pnpm universe:dry` drive `src/universe.js`; CIK is the
primary key and ticker reuse leaves the old CIK row delisted. `activeUniverse`/`universeForPricing` bound
later discovery and price passes. Covered by `test/universe.test.js` with a fake exchange transport.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

