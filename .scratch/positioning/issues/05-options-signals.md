# 05: Options signals

**What to build:** Unusual call/put volume against the 20-day median with rising open interest and a 500-contract floor, plus a skew proxy from open interest by moneyness against spot when coverage is sufficient.

**Blocked by:** 04, 03

**Status:** ready-for-agent

- [ ] Volume signals require 4× median, rising OI and the contract floor.
- [ ] Put and call directions map to the right kinds.
- [ ] Skew classifies bullish/bearish from the moneyness OI ratio when coverage suffices.
- [ ] Thin coverage emits volume only and says skew unavailable.
- [ ] Ratios persist on the signal; reruns do not duplicate.
