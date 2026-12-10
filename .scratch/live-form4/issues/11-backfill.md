# 11: Twelve-month backfill for calibration

**What to build:** Historical Form 4 ingest for the universe covering twelve months, used only to calibrate strength, half-lives and actor priors. The ledger stays forward-only and empty until go-live.

**Blocked by:** 05, 06

**Status:** ready-for-agent

- [ ] A backfill command walks submissions history pages and parses historical filings at the polite rate.
- [ ] Backfilled signals are marked for calibration and dated by acceptance and transaction dates.
- [ ] Twelve months are covered, with progress, resume after interruption and a dry-run count.
- [ ] Pre-2023-style filings without 10b5-1 flags parse without failing.
- [ ] Backfill never creates ledger picks or cohorts retroactively.
- [ ] Survivorship and amendment bias are recorded in the operator notes.
- [ ] Calibration output populates role-prior evidence and can be inspected before go-live.
