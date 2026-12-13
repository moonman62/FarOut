# 09: House backfill

**What to build:** Twelve months of House PTR history, resumable, calibration-only, with historical pricing in chunks. The forward ledger stays empty.

**Blocked by:** 05

**Status:** resolved

- [x] The backfill walks index years and pages, paced and resumable at the unfinished page.
- [x] Rows are calibration-marked and dated by trade and filing dates.
- [x] A scan or unresolved filer does not abort the page.
- [x] Twelve months are covered, with progress and a dry-run count.
- [x] No ledger pick or cohort is created retroactively.

## Comments

- `house-ptr.discover({mode:"backfill"})` walks every annual index year the window touches (one
  paced ZIP request per year), keeps only `P` rows whose filing date is inside the window, and
  splits each DocID class into pages of `HOUSE_BACKFILL_PAGE_SIZE`. The progress subject is
  `{year}-{class}`, so a kill resumes at the unfinished page and a finished class costs no PDF. A
  bad year index fails that year without moving its progress; other years continue.
- The run still goes through `intakeCandidate`. A declared optional `source.price` hook runs after
  parse and before the store: the House hook requests explicit 90-day chart chunks around each
  printed trade date and leaves the store's trade-date close lookup honest.
- A missing historical bar is recorded in `price_unpriced_days` and returned as an unpriced
  expectation the report lists; it is never back-filled from an older close.
  `priceSignalsFromCache` now skips calibration rows, so the nightly pass cannot silently re-price
  the evidence a completed run reported; a shared price expectation clears only when no unpriced
  signal on that ticker/day remains.
- Scan (`needs_ocr`), malformed (`rejected`) and unresolved-filer documents are per-row barriers:
  counted and stepped over, never page aborts. The job wraps source discovery so a source-wide
  failure leaves every progress row untouched.
- `pnpm backfill` wires the House transport and says so; `--dry-run` walks the years and pages and
  counts candidates without a PDF request. No ledger stage runs, so no cohort or pick is created.
- `test/house-backfill.test.js` (10 tests) covers year/page walking, resume, dry-run, scan and
  unresolved barriers, fail-closed years, chunked pre-store pricing, explicit unpriced expectations
  and the nightly re-pricing boundary.
