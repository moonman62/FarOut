# 02: Source contract and descriptor

**What to build:** A source interface of discover and parse behind which each data source sits, plus a descriptor declaring provenance floor, lag kind, eligibility rule, reliability discount, expected move, cadence and allowed kinds. Scoring reads the descriptor.

**Blocked by:** 01

**Status:** resolved

- [x] A fake source implements discover/parse and runs through nightly and backfill without job edits.
- [x] A descriptor is validated at registration; a missing or malformed field fails loudly.
- [x] Scoring reads source properties only, with no source-id branch.
- [x] Source id and provenance floor appear on stored signals.
- [x] An empty discovery result stores nothing and leaves the cursor alone.

## Comments

- `src/sources/contract.js` is the contract: every descriptor field is required and validated, the
  eligibility rule is a registered name, and `src/sources/index.js` is the one registration point.
  `src/sources/form4.js` is the first adapter; jobs take a `sources` list and never name one.
- `src/intake.js` is now source-agnostic: the source declares document kind and extension, fetches
  bytes, owns the URL builder and actor key, and dispatches its parser. No CIK is assumed.
  `needs_ocr` is a typed outcome in intake and retry; both jobs count it. `src/outcome.js` owns the
  outcome → report classification for all three callers.
- Cursors and backfill progress are keyed `(source_id, subject)`; the subject need not be a CIK.
  Signals and the inbox carry `source_id` and `provenance_floor`; scoring applies the floor, the
  reliability discount, the descriptor expected move and the eligibility rule with no id branch.
- `test/source-jobs.test.js` runs a fake source through nightly and backfill unchanged, including a
  cursor with a ticker subject and a `needs_ocr` document. `test/db-columns.test.js` covers every new
  column and both primary-key rebuilds. `pnpm check` (388 tests) and `pnpm smoke` are green.
- Merge risk for 03/04: the House source must register a `committee_fit` eligibility rule, use a
  `pdf` document kind, and supply its own actor key and URL builder; it must not touch the jobs.
