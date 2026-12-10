# 11: Twelve-month backfill for calibration

**What to build:** Historical Form 4 ingest for the universe covering twelve months, used only to calibrate strength, half-lives and actor priors. The ledger stays forward-only and empty until go-live.

**Blocked by:** 05, 06

**Status:** done

- [x] A backfill command walks submissions history pages and parses historical filings at the polite rate.
- [x] Backfilled signals are marked for calibration and dated by acceptance and transaction dates.
- [x] Twelve months are covered, with progress, resume after interruption and a dry-run count.
- [x] Pre-2023-style filings without 10b5-1 flags parse without failing.
- [x] Backfill never creates ledger picks or cohorts retroactively.
- [x] Survivorship and amendment bias are recorded in the operator notes.
- [x] Calibration output populates role-prior evidence and can be inspected before go-live.

## Comments

2026-12-10 â€” Implemented on `ticket/11`. `runBackfill(db, { transport, now })` is the seam: it
walks `filings.recent` and `filings.files[]` pages through `transport.submissionsPage`, newest
first, stops at the twelve-month floor, fetches the raw XML at the transport's one-request-a-second
pace, and stores through `storeFiling` with `calibration = 1` and the run id. `src/backfill.js` is
the pure window/page/row selection; `src/calibration.js` computes the role evidence; the operator
notes are rewritten per run to `data/backfill/notes.md` and mirrored in the calibration read.

Resume is a `backfill_progress` row per issuer with `pages_done`; the page cursor advances only
after a whole page completes, and an interrupted page is replayed (stores are idempotent). A
completed issuer is skipped unless `--restart`; the nightly `ingest_cursors` row is untouched, so
the seven-day nightly window does not grow. `pnpm backfill:dry` walks and counts without fetching a
document or writing progress; a dry-run `backfill_runs` row is kept for the audit trail.

History pricing bypasses Yahoo's one-year `range` cap with explicit `period1`/`period2` chunks
(`ensurePriceHistory`), at most 90 days each, and records covered windows in
`price_history_ranges` so a resume reuses them. A failed chunk leaves its dates absent; the row is
unpriced rather than filled.

Dates: `observed_at` is the acceptance timestamp and `informed_at` the transaction date, as the
parser already sets. Pre-2023 documents have no `aff10b5One` and store with `plan_flag = 0`; the
`pre-2023-no-flags.xml` fixture covers it end to end. A 403/404 on any re-offered accession is a
tolerated deletion, same as the nightly path. Delisted universe rows are walked, which reduces
survivorship bias; the notes state what remains.

Ledger isolation: the job imports no ledger module and writes no `cohorts`, `paper_books`,
`paper_positions` or `outcomes` row. A test pre-seeds a sentinel cohort and book and asserts they
survive; the next ticket can build cohorts from live rows without a retroactive backfill. With
ticket 08 merged, the *nightly* ledger day does open cohorts for every current live signal the
backfill left behind â€” 08's designed "settle a past entry" path â€” so the backfill leaves the ledger
empty, but the first job after it will not.

Calibration: a hit is a backfilled P/S row whose direction-signed issuer return over the next 20
trading days, entered at the next close and split-adjusted, is positive. Evidence lands in
`calibration_evidence` per role (never per cohort), is recomputed from scratch so a resume cannot
inflate a sample, and is readable at `pnpm backfill:report` and `GET /api/v1/calibration`. Signals
without an entry or exit bar stay `pending` and excluded. Role priors stay the ADR-0007 constants;
the report shows the prior, `n`, hits, empirical, shrunk posterior and `usable` at `n â‰¥ 5` so a
human can decide whether to tune them. The bias list is `operator_notes` on the read and the
generated file.

Tests: `test/backfill.test.js` (window, page/row selection, dry run, calibration marks, resume,
403 deletion, delisted names, out-of-order cluster re-derivation, calibration and idempotence,
guards, nightly refetch parity), `test/price-history.test.js` (chunk bounds, provider URL, cache
reuse, failed-chunk retry), `test/backfill-cli.test.js` (demo refusal, empty universe, report,
usage), `test/calibration-api.test.js` (live and demo reads), `test/db-columns.test.js` (new
columns), `test/sec-transport.test.js` (history page URL). `pnpm test` 233 pass and `pnpm smoke`
pass without network.

Out of scope and left for later: cohort creation from live signals (08), ledger reads for agents
(12), the 90-day raw XML prune (12), and the scheduled runbook (13).

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

