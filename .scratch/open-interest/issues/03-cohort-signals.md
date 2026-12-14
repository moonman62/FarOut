Status: ready-for-agent
Blocked by: 01, 02

# Cohort signals

## What

Derive the three kinds from stored observations, with the percentile baseline and the observation floor.

## Work

- `src/signals-cohort.js` (or the source's classifier module): for each market and report date, compute
  the two net shares, the surge, and compare against the trailing-three-year percentile of the same
  category's stored shares.
- Under `COT_MIN_OBSERVATIONS` for a category, store the observation and emit nothing; count it as held
  in the inbox note.
- One signal per root per kind per report date, `informed_at` the as-of date, `observed_at` the
  publication instant, `anticipatory = 1`, strength by `ratio` against `COT_RATIO_TIERS`.
- Detail text names open interest, the net position, the share and the percentile it beat.

## Acceptance

- 99 observations emit nothing and are counted as held; the 100th can fire.
- A share at the 90th percentile fires, one below it does not.
- A surge of 24% or a base under 20,000 does not fire.
- The detail names the numbers and the percentile.
