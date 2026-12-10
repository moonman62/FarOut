# ADR 0006 — A forward-only paper ledger with pre-registered rules

Status: accepted (2026-12-10)

## Context

AIX is unfalsifiable while its inputs are authored. We need an honest scoreboard, fixed before data arrives so rules cannot be fitted after the fact.

## Decision

- **Cohorts:** every live signal opens a virtual position in its direction, held 5 days primary and 20 days secondary, entry at the next trading-day close.
- **Portfolio:** two unlevered books. Daily snapshot of AIX: the top 10 bullish names at ≥58 form the long book; the top 10 bearish at ≥58 form the separately-reported short book. Equal weight within each, same entry and holds, overlapping, no compounding. $100k notional per book for cost maths.
- **Costs:** one flat 15 bps round-trip cost per position, charged **once** across entry and exit (not 15 bps per side). It is applied as a single subtraction from the position's issuer return when the horizon closes; the benchmark legs carry no cost.
- **Benchmarks:** SPY primary, sector ETF secondary.
- **Validity:** a pick or cohort needs a usable entry close; otherwise it is recorded `unpriced` and excluded from metrics, never filled at a guess.
- **Timing:** ingest at 23:30 ET builds the day's snapshot on that day's close; entry is the next close.
- **Metrics:** mean and median excess return, hit rate, information coefficient of AIX against forward 5-day excess, paper max drawdown.
- **Ledger:** append-only. Corrections are new events; a pick is never rewritten after the fact. Cohort results exist only once the horizon closes.
- **Backfill:** 12 months of Form 4 history calibrates alpha, strength and half-lives; the ledger itself starts empty at go-live. Survivorship and amendment bias are documented.
- **Success, read at 60 trading days:** ≥150 cohorts, mean 5-day excess > 0 after costs, hit ≥52%, IC ≥0.05, positive portfolio excess.
- **Iterate:** on a miss, tune strength and half-lives before adding lenses.
- **Kill:** at 120 days with no positive read, retire AIX and rethink the thesis.

## Consequences

- Results arrive slowly; the first meaningful read is roughly three months out.
- Overlapping cohorts create correlated observations; the IC is reported alongside raw hit rate, not instead of it.
- The ledger is not an execution record: no slippage beyond the flat cost, no borrow, no capacity.
- Because rules are public and versioned, a later change must bump `ledger_version` and restart the count.
