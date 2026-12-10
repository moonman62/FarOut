# 08: Paper ledger engine

**What to build:** The append-only ledger from ADR-0006: daily snapshots, a bullish long book and bearish short book of top ten at ≥58, next-close entry, 5- and 20-day cohorts, 15 bps round-trip, SPY and sector benchmarks, and outcomes including unpriced exclusion.

**Blocked by:** 06, 07

**Status:** ready-for-agent

- [ ] Each trading day records the AIX snapshot before any entry is created.
- [ ] Long and short books each take the top ten eligible names at ≥58, equal weight, with no compounding or leverage.
- [ ] Entries fill at the next trading day's close; a missing entry close marks the pick unpriced.
- [ ] Every live signal opens 5-day and 20-day direction-signed cohorts with the same costs and entry rule.
- [ ] Outcomes compute excess versus SPY and the sector ETF, hit rate, information coefficient and paper drawdown.
- [ ] The ledger is append-only: a correction is a new event and an existing pick is never rewritten.
- [ ] A cohort result exists only after its horizon closes, and unpriced days wait rather than guess.
