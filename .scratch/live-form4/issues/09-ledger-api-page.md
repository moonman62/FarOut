# 09: Ledger API and page

**What to build:** Read-only ledger endpoints and a Ledger page showing both books, open cohorts, closed outcomes, IC, drawdown and the success or kill verdict measured against the pre-registered thresholds, plus an ingest health strip.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] `GET /api/v1/ledger` returns rules version, counts, metrics and the current success-read status.
- [ ] `/ledger/books` and `/ledger/cohorts` return open and closed rows with entry, outcome and unpriced state.
- [ ] The Success read shows 60-day thresholds and progress against each; the kill clock shows days to 120.
- [ ] The page renders long and short books separately, equal-weight, and labels the paper nature and rules version.
- [ ] Drawdown and IC are shown with their sample size, and thin samples are labelled thin.
- [ ] The ingest health strip shows last run, last success and rejects; a failed run is visible on the page.
- [ ] Demo mode has no ledger page; live empty state explains that results arrive after the first horizon.
