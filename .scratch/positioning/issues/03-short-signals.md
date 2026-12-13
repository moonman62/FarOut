# 03: Short-interest signals

**What to build:** Parse the FINRA CSV to universe issuers by CIK, detect surge and drop against the prior cycle, handle class shares, sentinel days-to-cover and zero ADV, and emit threshold-only signals with dates, ratio and days-to-cover.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Symbols map to universe CIKs including class-share flattening.
- [ ] Surge/drop fire only past 20% change, 0.5% float and DTC 2.
- [ ] `999.99` and zero ADV become explicit states, never numeric noise.
- [ ] Quiet names emit nothing; a cycle rerun stores nothing twice.
- [ ] `informed_at` is settlement, `observed_at` publication; scoring ages on publication.
