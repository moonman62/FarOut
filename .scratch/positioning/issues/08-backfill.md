# 08: Short-interest backfill

**What to build:** Twelve months of FINRA cycles, calibration-only, resumable per cycle, with no ledger pick or cohort.

**Blocked by:** 03

**Status:** resolved

- [x] Cycles inside the window are walked oldest first and resume at the failed one.
- [x] Rows are calibration-marked; no alert, pick or cohort.
- [x] A bad cycle leaves its progress untouched and continues.
- [x] Dry run counts cycles without fetching.

## Comments

Implemented in `src/sources/finra.js` discovery, `src/run-backfill.js` and the pure calendar helpers in
`src/finra.js`. The operator asked for oldest-first, so the walk differs from the ticket's original
"newest first": a newest cycle has no prior yet, and a newest-first walk emits nothing on the first
pass. Each cycle is one progress subject; the immediate predecessor is attached to the candidate and
the job makes it readable before the store.

Retention prunes raw bytes after ninety days, so a pruned prior is fetched again before its dependent
cycle is compared. If it still cannot be read (a 404, a persistent error or a non-parsed state) the
cycle is skipped with the reason on the report and keeps its progress for the next run. The oldest
in-window cycle gets its out-of-window predecessor as a prior seed. The store refuses a calibration
cycle with no readable prior, so a missing chain cannot be stored against an older denominator.

The backfill intake passes `alerts: false` and calibration rows stay out of `liveQualifyingSignals`,
so a rerun neither mints nor clears a forward alert. No ledger stage runs. Only a row that clears the
change and cover floors is priced, ten days before and forty after publication, capped at the run
instant; OCC history stays out. The dry run lists the in-window cycles and never fetches.

Proven in `test/finra-backfill.test.js` (order, prior seed, resume, bad-cycle continuation, pruned
prior refetch and skip, dry count, no alert/pick/cohort) and the calendar tests in
`test/finra-calendar.test.js`.
