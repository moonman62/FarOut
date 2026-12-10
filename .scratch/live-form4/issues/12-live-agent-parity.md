# 12: Live agent parity and retention

**What to build:** Make the agent contract safe in live mode: `source`, `as_of` and `demo: false` everywhere, live-specific unknowns (unpriced days, superseded filings, thin actor evidence), ledger reads for agents, and 90-day raw-XML pruning. Prove demo and live are isolated.

**Blocked by:** 07, 08

**Status:** ready-for-agent

- [ ] Briefs in live mode carry `demo: false`, `as_of`, and unknowns for unpriced days, superseded evidence and actors below the cohort floor.
- [ ] Live briefs name the ingest run the evidence came from.
- [ ] Agents can read ledger books, cohorts and the success read without UI access.
- [ ] Raw XML older than 90 days is pruned while signals, bars and ledger remain and their provenance URL still resolves.
- [ ] A briefing cannot accidentally cite demo rows; a test asserts no cross-database leakage.
- [ ] The methodology version and source appear in every live response.
- [ ] `llms.txt` and the API page explain live mode and the ledger.
