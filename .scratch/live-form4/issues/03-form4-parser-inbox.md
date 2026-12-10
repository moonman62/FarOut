# 03: Form 4 parser and filing inbox

**What to build:** Parse raw Form 4 XML into signal rows â€” or a typed rejection â€” for non-derivative `P` and `S` rows. Every fetched filing lands in a local inbox with parse state, so silence is explainable. One row per transaction, all owners retained, first owner the lead actor, plan and late flags recorded, provenance linking the accession and raw XML.

**Blocked by:** 01

**Status:** done

- [x] A recorded filing parses into one signal per non-derivative `P`/`S` row with a stable row key.
- [x] Only non-derivative rows count; a filing with an exercise plus a sale produces one sale signal, not two.
- [x] Joint filings keep every owner but produce one signal with the first owner as lead.
- [x] Flagged 10b5-1 sales classify as plan exits; late filings are flagged, not dropped; missing flags are tolerated.
- [x] Malformed XML, absent XML and unknown codes produce typed rejections with reasons in the inbox.
- [x] Provenance includes accession, table, row index and a filing URL, and the inbox page shows state.
- [x] Parsing needs no network and covers pre-2023 schema shapes.

## Comments

Implementation: `src/form4.js` (pure XML parser, typed rejections), `src/filings.js` (inbox store, idempotent on accession), `src/routes/filings.js` and `public/views/filings.js`. Tests drive both seams and the HTTP page; fixtures are recorded EDGAR XML with hand-written malformed/absent/unknown cases, inventory in `test/fixtures/form4/README.md`. `pnpm test` and `pnpm smoke` pass.

Late coverage: a real filing accepted 2025-09-26 for a 2025-01-06 trade, with an empty `transactionTimeliness`, is flagged by the two-business-day rule; an explicit `L` shape is covered by `late-flag-explicit.xml` because a recorded `L` did not turn up in 140 sampled late-text filings. `missing_accession` is an extra rejection the store can emit, beyond the ticket.

Out of scope and left for later: discovery/cursors (04), supersession on `4/A` (05), and price fallback for absent `transactionPricePerShare` (06/07 â€” the parser records `0`).

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

