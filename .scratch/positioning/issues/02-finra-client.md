# 02: FINRA client and cycle discovery

**What to build:** The FINRA consolidated short-interest source: official settlement calendar, publication-day cursor, async POST plus S3 result download, raw CSV hash, and fail-closed malformed or empty cycles.

**Blocked by:** 01

**Status:** resolved

- [x] Discovery derives the official publication date and pulls once per cycle.
- [x] An async 202 result is followed to its signed result file.
- [x] Raw CSV is hashed and retained; a rerun does not refetch the cycle.
- [x] Empty or malformed cycle fails without advancing the cursor.
- [x] A read-only `finra:probe` validates the endpoint on demand.

## Comments

Implemented on `ticket/pos-02`. `src/finra.js` owns the Rule 4560 settlement calendar (15th and last
business day, previous business day when needed), publication on the seventh business day, the
`ratio` cycle validator and the paced async transport. `src/sources/finra.js` registers
`finra-short` with the positioning descriptor, a `publication` cursor keyed by settlement, and the
raw-retrieval store. `pnpm finra:probe` is read-only; ingest, retry and backfill compose the
transport. Live probe and a live temp-DB intake both passed: settlement 2026-11-30, 22,555 rows,
9,559,886 bytes, retained SHA-256 matches the inbox, cursor at `2026-11-30`.

The live API result is a **JSON array**, not CSV (`Accept: text/csv` is rejected, and the signed S3
object is `application/octet-stream` with a `.json` name). The source therefore declares
`document.kind: json`; the validator also accepts a CSV body as a fallback. Ticket 03 owns row
mapping, `publication_date`/`settlement_date`/`ratio`/`days_to_cover` on signals and alerts.

## Risks for 03

- Rows are 22.5k per cycle at ~9.6 MB; map only universe CIKs and do not hold a second copy.
- `symbolCode` is flattened (`BRKA`, `BRKB`) and has no CIK; join through the universe, never a
  prefix. 394 symbols exceed five characters.
- `daysToCoverQuantity` 999.99 and `averageDailyVolumeQuantity` 0 mean no ADV; keep both explicit.
- `stockSplitFlag: S` and `revisionFlag: R` are strings or null; store the flags, do not divide.
- `changePercent` is signed; the surge/drop ratio is `abs(changePercent) / 20`, and the 20% floor
  stays a hard gate below any tier.
- The publication date comes from the calendar, not the fetch time; the S3 link expires (~12 h) so
  never record it as `source_url` (the API URL is recorded).
- A 204 before the file posts is deliberately retried with the cursor parked; do not treat it as an
  empty cycle.
