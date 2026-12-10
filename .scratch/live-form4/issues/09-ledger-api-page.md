# 09: Ledger API and page

**What to build:** Read-only ledger endpoints and a Ledger page showing both books, open cohorts, closed outcomes, IC, drawdown and the success or kill verdict measured against the pre-registered thresholds, plus an ingest health strip.

**Blocked by:** 08

**Status:** done

- [x] `GET /api/v1/ledger` returns rules version, counts, metrics and the current success-read status.
- [x] `/ledger/books` and `/ledger/cohorts` return open and closed rows with entry, outcome and unpriced state.
- [x] The Success read shows 60-day thresholds and progress against each; the kill clock shows days to 120.
- [x] The page renders long and short books separately, equal-weight, and labels the paper nature and rules version.
- [x] Drawdown and IC are shown with their sample size, and thin samples are labelled thin.
- [x] The ingest health strip shows last run, last success and rejects; a failed run is visible on the page.
- [x] Demo mode has no ledger page; live empty state explains that results arrive after the first horizon.

## Comments

Implementation: `src/ledger-read.js` wraps the engine's raw metrics and rows without inventing any; `src/routes/ledger.js` serves the three read-only endpoints; `LEDGER_SUCCESS` in `src/config.js` is ADR-0006's five thresholds verbatim plus the thin-sample floors. `public/views/ledger.js` is the page (mode-gated demo state, live first-horizon empty state, separate books, thin labels, unpriced and correction evidence) and `ingestStatus` now reports `health` and `last_bad_night`, with `partial` never counted as a success. Metrics filter to the current rules version and unpriced rows stay out of them while remaining visible. Tests: `test/api-ledger.test.js`; `pnpm test` and `pnpm smoke` pass.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

