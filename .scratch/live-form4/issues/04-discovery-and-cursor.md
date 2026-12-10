# 04: Submissions discovery and cursor

**What to build:** The nightly discovery stage: per-issuer submissions lookup, per-issuer cursor, seven-day catch-up after downtime, idempotent storage, dry run and cheap holiday exit. A fetched filing becomes a live signal end to end through the ingest command.

**Blocked by:** 02, 03

**Status:** done

- [x] Ingest polls the transport only for universe CIKs, filtered to forms 4 and 4/A with acceptance past the cursor.
- [x] Every fetched accession is stored once; rerunning the same window creates no duplicates.
- [x] A cursor advances only after a filing is stored or rejected, and a seven-day gap is caught up.
- [x] Weekend and holiday runs exit without transport calls and say so.
- [x] Dry run lists what would be fetched and stored without writing.
- [x] The ingest status payload exposes last run, last success, counts and current errors.
- [x] A synthetic new filing appears as a sourced live signal in the desk after one ingest run.

## Comments

2026-12-10 â€” Implemented on `ticket/04`. `src/run-daily.js` is the single-flight job; `pnpm ingest` / `pnpm ingest:dry` are the entry. Discovery polls only `ingestUniverse` (active universe rows plus watched names, delisted included when watched) through `src/sec.js`, which declares `FarOut/0.2 (personal desk; <contact>)`, paces one request per second and backs off on 403/429/5xx. `src/discovery.js` selects forms `4` and `4/A` strictly past the cursor with a seven-day floor. `src/market-calendar.js` makes weekend and observed New York holiday runs skip before any request.

Idempotency has three layers: an accession already in the inbox is not refetched, `row_key` is unique, and the cursor only advances inside the same transaction as the store/rejection. A fresh `running` row blocks a second run; a stale one does not. Raw XML lands under `data/raw/<accession>.xml` (ignored by git, 90-day retention is ticket 34/retention work). `GET /api/v1/ingest/status` and `src/ingest-status.js` expose last run, last success, counts and current errors.

Merge risks handled explicitly: `transaction()` now nests through savepoints so `runDaily` can wrap `storeFiling`'s own transaction; the ingest shell has a real paced transport with a fake-clock test; `ensureIssuer` no longer freezes the first CIK on a zero-price stub, and `scoreSignal` stays finite when price is still `0` (ticket 06 fills prices).

Tests: `test/ingest.test.js` (fake transport, in-memory SQLite, end-to-end desk read), `test/discovery.test.js`, `test/sec-transport.test.js` (fake clock), `test/market-calendar.test.js`, `test/ingest-status.test.js`, `test/ingest-cli.test.js`, `test/db-transaction.test.js`. `pnpm test` and `pnpm smoke` pass with no live network.

Out of scope and left for later: amendment supersession and the `deleted` inbox state (05), price fallback and bar fetches (06), AIX-2 (07), alerts (10), backfill (11). A 403/404 is recorded as a tolerated rejection now; 05 upgrades it to `deleted`.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

