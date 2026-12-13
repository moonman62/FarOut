# 06: Congressional scoring

**What to build:** Congressional scoring from the descriptor: band-midpoint strength capped at 4, committee fit as the only eligibility route, relationship discount, and a separate late-disclosure kind beyond 45 days. No lens branch in the scorer.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] Strength derives from the band midpoint tiers and clamps at 4; fit can reach 5.
- [ ] Committee-fit rows are index-eligible; non-fit rows stay in history and the feed.
- [ ] Spouse and dependent rows carry the 0.8 posterior-alpha discount.
- [ ] A filing past the statutory deadline is flagged, and past 45 days emits `late_disclosure`.
- [ ] Descriptor values select half-life, expected move and discount with no source branch.
- [ ] Unpriced rows stay out of AIX.
