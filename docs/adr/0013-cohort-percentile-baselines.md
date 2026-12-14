# ADR 0013 — cohort thresholds are percentiles, not typed numbers

Status: accepted (2026-12-14)

## Context

The physical lens's thresholds are absolute shares (20% of registered withdrawn, half a day's notices
unmatched). Those work because the units are physical and the ranges are narrow. A net cohort position
has no such range: gold swap dealers run 40–58% net short on a quiet week and 60% is not the same
extreme on copper. A typed threshold would need hand-tuning per market, and would age.

## Decision

`dealer_net_short_extreme` and `managed_money_net_long_extreme` fire at the 90th percentile of that
category's own net share over the trailing three years, from the observations the source itself stores.
No kind fires under 100 stored weeks — the surge included, so a four-week change is never judged on a fortnight of history. The percentile is computed at classification time, so the
threshold moves with the market and with no config edit.

## Considered options

- **Typed shares per market.** Honest but fragile: three numbers to tune, and no answer for a market
  whose regime shifts.
- **A z-score against the mean.** Assumes normality the tails do not have; a percentile does not.
- **Absolute contract counts.** The original mistake — a count says nothing without the market's size.

## Consequences

The lens is silent until the floor is met, which for a fresh desk means a backfill. The first signals
are therefore months away on live data alone, and `pnpm cot:backfill` exists for that. A percentile of
exactly 100 weeks is also thin, so the floor is a minimum, not a target.
