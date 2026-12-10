# 08: Paper ledger engine

**What to build:** The append-only ledger from ADR-0006: daily snapshots, a bullish long book and bearish short book of top ten at â‰¥58, next-close entry, 5- and 20-day cohorts, 15 bps round-trip, SPY and sector benchmarks, and outcomes including unpriced exclusion.

**Blocked by:** 06, 07

**Status:** done

- [x] Each trading day records the AIX snapshot before any entry is created.
- [x] Long and short books each take the top ten eligible names at â‰¥58, equal weight, with no compounding or leverage.
- [x] Entries fill at the next trading day's close; a missing entry close marks the pick unpriced.
- [x] Every live signal opens 5-day and 20-day direction-signed cohorts with the same costs and entry rule.
- [x] Outcomes compute excess versus SPY and the sector ETF, hit rate, information coefficient and paper drawdown.
- [x] The ledger is append-only: a correction is a new event and an existing pick is never rewritten.
- [x] A cohort result exists only after its horizon closes, and unpriced days wait rather than guess.

## Comments

Implementation: `src/ledger.js` (pure rules: eligibility, book selection, signed net return, excess, hit, Spearman IC, max drawdown), `src/ledger-run.js` (corrections â†’ fills â†’ snapshot â†’ books/cohorts â†’ closings, plus `ledgerMetrics`), `src/market-calendar.js` (`nextTradingDay`/`addTradingDays`), `priceLedgerDay` in `src/prices.js`, and the `daily_ranks`/`ledger_days`/`ledger_events`/`cohorts`/`paper_books`/`paper_positions`/`outcomes` SQL in `src/repo.js`. `runDaily` prices, then runs the ledger in a transaction after discovery; a ledger failure makes the run partial rather than losing the ingest.

Rules are pre-registered in `LEDGER_RULES_VERSION` (`ledger-1`): $100k per book, 10 equal slots, AIX â‰¥ 58, 15 bps round trip, horizons 5/20, SPY plus the mapped sector ETF. Eligibility gates on `components.priced`, never `priced_since`. Fills and exits use `returnBetween`/`marketValue`, so splits are applied to the share count and never to a raw close ratio. The price pass adds SPY, every mapped sector ETF and any held delisted ticker to the active universe.

Evidence: `test/ledger-math.test.js` holds hand-worked book, cost, excess, IC and drawdown examples. `test/ledger.test.js` drives the job seam with fake transports: snapshot before picks, next-close fill, an absent entry marked unpriced with no outcome, exact 5/20 horizons and close-only results, top-ten equal-weight selection, unpriced components excluded, a same-day rebuild not rewriting the snapshot, supersession appending one event while the fill stands, SPY/sector pricing, and costed excess/IC/drawdown. `test/market-calendar-ledger.test.js` covers weekend/holiday skipping. `pnpm test` (223 tests) and `pnpm smoke` pass.

Known limits: the ledger is not exposure â€” books are overlapping and separately reported, and drawdown is mark-to-market on the paper curve; a benchmark close missing at entry or exit leaves `benchmark_return` null and the excess excluded rather than guessed. Ticket 09 consumes `ledgerMetrics` for the success read.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

