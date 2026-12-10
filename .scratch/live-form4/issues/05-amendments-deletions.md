# 05: Amendment supersession and deletion tolerance

**What to build:** When a Form 4/A arrives, the rows it restates or withdraws stop counting. The original is retained and points at its superseder. A previously seen accession that later 403s or 404s does not crash a run.

**Blocked by:** 04

**Status:** done

- [x] A 4/A matching original submission date, period, owner and rows supersedes those rows; originals keep a `superseded_by` pointer.
- [x] A restated-only amendment leaves an identical signal count; a withdrawing amendment removes rows from the index.
- [x] Scoring and the ledger build only from the newest non-superseded document.
- [x] Re-fetching an accession that now 403/404s records a tolerated deletion without failing the run.
- [x] The inbox shows an amended marker and both accessions.
- [x] Original plus amendment never sum into extra conviction.

## Comments

2026-12-10 â€” Implemented on `ticket/05`. `storeFiling` applies supersession inside its existing transaction and before the new rows are written. `repo.amendmentCandidates` matches on issuer, `period_of_report`, owner CIK set and `dateOfOriginalSubmission`; the row content signature (`table|kind|informed_at|shares`) must match at least one row for a candidate to count as an amendment, and every accession in a chain is retained with `superseded_by`. Rows the amendment does not repeat are withdrawn by omission. `amendment_of`, `original_submission_date` and `deleted_at` are new inbox columns; `signals.withdrawn_at` marks a deletion-withdrawn row. `CURRENT_SIGNAL` (`superseded_by IS NULL AND withdrawn_at IS NULL`) is the one predicate `/api/v1/signals`, `signalsForIssuer`, `allSignals`, scoring and dossiers read, so ticket 08 has a single seam to build from. A brief states how many rows are excluded.

Deletions: a 403/404 on a selected accession is `recordDeletedFiling` â€” state `deleted`, `deleted_at` set, rows withdrawn, cursor advanced, run stays `ok`; `report.deletions` counts it and the CLI prints it. A parsed accession is refetchable when discovery offers it again (rewound cursor or backfill), which is how a post-acceptance deletion becomes reachable; row keys keep the refetch idempotent.

Tests: `test/amendments.test.js` (restatement, withdrawal, owner/period mismatch, refetch idempotency, brief unknown, AIX parity against an amendment-only database), `test/ingest.test.js` (first-fetch 403 deletion, re-fetch deletion end to end), `test/api-filings.test.js` (amended and deleted inbox objects, both accessions), `test/db-columns.test.js` (migration adds the columns). `pnpm test` 157 pass and `pnpm smoke` pass with no live network.

Out of scope and left for later: `docs/SCORING.md` strength half-life detail for amendments (07), ledger cohorts and the 120-day kill (08), alert generation (10), and the 90-day raw XML prune.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

