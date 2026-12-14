Status: done
Blocked by: 01

# COT source

## What

A `cftc-cot` source that fetches the yearly disaggregated archive, stores the observation rows and the
open-interest series for the tracked markets.

## Work

- `src/sources/cftc-cot.js` behind the contract; `document.kind: "binary"`, extension `zip`.
- Discovery walks the CFTC release calendar: the candidate is the current publication day, subject
  `publication`, `external_id` the publication date. A publication already stored is not refetched.
- Parse reads the zip's `.txt`, splits CSV with quote handling, keeps rows whose market name matches
  exactly (case-insensitive) and whose as-of date is newer than the last stored report for that market.
  Unknown markets are counted in the note, not dropped silently.
- Store writes `cot_observation` for the three categories and `metal_open_interest`, then the inbox row
  carrying parsed, skipped and untracked counts.
- A malformed zip or a report with no tracked market throws and holds the cursor.

## Acceptance

- A captured archive week parses to three markets, each with prod_merc, swap and m_money rows, units
  and open interest.
- A row already stored is not written twice.
- An unknown market is noted.
- A zip with no tracked market throws.

## Live run

2026-12-14: pnpm ingest --source=cftc-cot fetched ut_disagg_txt_2026.zip direct from CFTC (200, 2.4 MB), parsed 3 markets over 49 weeks, stored 294 observations and 147 open-interest prints, 0 rejects. pnpm cot:probe printed the same archive read-only afterwards.
