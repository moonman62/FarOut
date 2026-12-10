# 12: Live agent parity and retention

**What to build:** Make the agent contract safe in live mode: `source`, `as_of` and `demo: false` everywhere, live-specific unknowns (unpriced days, superseded filings, thin actor evidence), ledger reads for agents, and 90-day raw-XML pruning. Prove demo and live are isolated.

**Blocked by:** 07, 08

**Status:** done

- [x] Briefs in live mode carry `demo: false`, `as_of`, and unknowns for unpriced days, superseded evidence and actors below the cohort floor.
- [x] Live briefs name the ingest run the evidence came from.
- [x] Agents can read ledger books, cohorts and the success read without UI access.
- [x] Raw XML older than 90 days is pruned while signals, bars and ledger remain and their provenance URL still resolves.
- [x] A briefing cannot accidentally cite demo rows; a test asserts no cross-database leakage.
- [x] The methodology version and source appear in every live response.
- [x] `llms.txt` and the API page explain live mode and the ledger.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

