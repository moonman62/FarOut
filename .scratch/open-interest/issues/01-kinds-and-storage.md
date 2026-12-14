Status: ready-for-agent
Blocked by: none

# COT kinds, percentiles and the root series

## What

Declare the three cohort kinds, their thresholds and the two root series tables, so a source can emit
and scoring can rank.

## Work

- `src/config.js`: `KINDS` entries for `dealer_net_short_extreme`, `managed_money_net_long_extreme`,
  `open_interest_surge` on the `futures` lens, the spec's half-lives and expected moves.
- `COT_PERCENTILE = 0.9`, `COT_MIN_OBSERVATIONS = 100`, `COT_BASELINE_YEARS = 3`,
  `COI_SURGE_RATIO = 0.25`, `COI_SURGE_SESSIONS = 4`, `COI_MIN_BASE = 20_000`,
  `COT_RATIO_TIERS = [1, 1.25, 1.5, 2, 3]`, and the exact market names.
- `src/cohort.js`, I/O-free: `netShare(long, short, oi)`, `percentile(values, p)` (linear
  interpolation, sorted copy, throws on an empty array), and `surgeRatio(oi, prior, base)`.
- `src/schema.sql` and `src/db.js`: `cot_observation` and `metal_open_interest`, with a repo writer
  and reader for each.

## Acceptance

- Percentile of a known sorted and unsorted set returns the interpolated value, and an empty set throws.
- A net share is unitless and signed toward short for a negative net.
- Surge needs both the ratio and the base floor.
- Both tables migrate onto an older database.
