# 08: Short-interest backfill

**What to build:** Twelve months of FINRA cycles, calibration-only, resumable per cycle, with no ledger pick or cohort.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Cycles inside the window are walked newest first and resume at the failed one.
- [ ] Rows are calibration-marked; no alert, pick or cohort.
- [ ] A bad cycle leaves its progress untouched and continues.
- [ ] Dry run counts cycles without fetching.
