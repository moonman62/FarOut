Status: ready-for-agent

# Spec — source platform with House congressional disclosure

## Problem Statement

FarOut has one live source, Form 4. The thesis depends on cross-source corroboration, and every additional source currently means another copy of discovery, fetch, parsing and storage in the nightly and backfill jobs. As the operator, I need sources to be modules with a declared trust and eligibility contract, so adding congressional trades does not triple the intake code or hardcode lens rules in the scorer.

## Solution

A source contract plus one intake seam. Each source declares its provenance floor, lag semantics, eligibility rule, reliability discount and expected move, then implements discovery and parsing behind one interface. The nightly, backfill and retry jobs call one intake module. The first source is the House Clerk's periodic transaction reports: daily metadata index, per-document PDFs, encrypted-PDF text extraction, scanned reports typed `needs_ocr`, bioguide identity with a review queue, committee mapping, spouse/dependent discounts, late-disclosure events, and committee-fit eligibility. Senate, 13F and options follow later.

## User Stories

1. As the operator, I want a source to declare its trust and lag in one descriptor, so that scoring reads the source instead of branching on a lens.
2. As the operator, I want every source to implement the same discover/parse interface, so that the jobs stay one shape.
3. As the operator, I want one intake module shared by nightly, backfill and retry, so that deletion tolerance and raw retention exist once.
4. As the operator, I want the House index fetched once per day, so that discovery is one polite request, not a crawl.
5. As the operator, I want only `P` filing-type PTR originals on the current member list turned into candidates, so that unrelated filings are not fetched.
6. As the operator, I want encrypted electronic PDFs decrypted and text-extracted, so that machine-readable reports become signals without manual work.
7. As the operator, I want scanned reports typed `needs_ocr` in the inbox, so that an unreadable filing is visible rather than lost.
8. As the operator, I want the parsed filer matched to a bioguide identity deterministically, so that actor alpha follows the person.
9. As the operator, I want ambiguous name matches queued for review, so that two members with the same surname never share a track record silently.
10. As the operator, I want a trade on a committee-relevant issuer marked as a committee fit, so that unrelated trading is excluded from AIX.
11. As the operator, I want spouse and dependent rows kept but discounted, so that evasion channels count for less than the member's own trade.
12. As the operator, I want the transaction date and filing date both retained, so that lag is honest.
13. As the operator, I want every filing later than the statutory deadline flagged, and a separate late-disclosure event beyond 45 days, so that a disclosure failure scores on its own.
14. As the operator, I want strength derived from the reported amount band midpoint and capped below filing-exact certainty, so that a coarse range is not over-trusted.
15. As the operator, I want the full current membership universe ingested, so that committee changes do not require a code change to see a member.
16. As the operator, I want committee assignments refreshed from the official House list on demand, so that jurisdiction stays current.
17. As the operator, I want a twelve-month backfill marked calibration-only, so that priors have evidence without back-dating the ledger.
18. As the operator, I want congressional signals on the wire grouped by acceptance day, so that the feed reads as a sequence.
19. As the operator, I want a member page showing their committee, relationship mix and recent trades, so that the actor is legible.
20. As the operator, I want congressional evidence in the dossier with filing provenance, so that the source is checkable.
21. As the operator, I want watchlist alerts for high-strength committee-fit trades only, so that alerting stays useful.
22. As the operator, I want congressional signals in the ledger when priced and committee-fit, so that the lens earns or loses its place on measured evidence.
23. As the operator, I want one ratable filing per state in demo fixtures, so that the UI and tests work offline.
24. As the operator, I want late filings, scans, unmatched names and non-fit trades visible in the inbox, so that every rejection is explainable.
25. As an agent, I want committee fit, relationship and band on the signal payload, so that a brief can hedge appropriately.
26. As an agent, I want the source id and provenance floor on every signal, so that citations carry their trust level.
27. As the operator, I want a source health line per source, so that a House outage is distinguishable from an EDGAR one.
28. As the operator, I want the House source to fail closed on an empty or malformed index, so that a bad day does not delist candidates.
29. As the operator, I want the personal non-commercial use boundary recorded, so that access stays within the House terms.
30. As the operator, I want adding the next source to touch a descriptor, discovery and parser — not the job or the scorer.

## Implementation Decisions

- **Source contract.** Each source exposes `discover({ cursor, members, transport })` returning candidates with a stable external id, and `parse(document, context)` returning transaction rows or a typed rejection. A descriptor carries `id`, `lens`, `provenance_floor`, `lag_kind`, `eligibility_rule`, `reliability_discount`, `expected_move`, `cadence` and allowed kinds. Scoring reads the descriptor; no `if (source === …)` in scoring.
- **Intake seam.** One `intakeAccession(context, candidate)` returns `parsed | rejected | needs_ocr | deleted | skipped | error`. It owns fetch, raw naming and hash, store or deletion, attribution and classification. Callers keep cursor, page and dry-run policy; the cursor advances after the outcome. C1's duplicated intake is replaced before any new source lands.
- **House discovery.** One daily GET of `financial-pdfs/{YYYY}FD.zip`; its XML index is the only discovery input (`Prefix, Last, First, Suffix, FilingType, StateDst, Year, FilingDate, DocID`). Candidates are `P` rows for current members not yet seen by DocID. No per-member search, no crawling.
- **Document fetch.** Per-DocID PDF at `ptr-pdfs/{YYYY}/{DocID}.pdf`, paced 1/s with the shared contact User-Agent. PDF text via a single new dependency, `pdfjs-dist`, isolated behind a document-text seam so it can be swapped for Poppler later. Encrypted empty-password PDFs decrypt; scans with no text layer reject as `needs_ocr`.
- **Parsing.** Field labels and row geometry from the research note. Rows must carry asset, transaction type, date, amount band and owner relation. Exact amounts where printed override the band. Amendments detected from the PDF `FILINGS` field, not the search label; an amendment supersedes its original accession.
- **Identity.** Deterministic match on last name, first name, state and district against `MemberData.xml`, which also supplies bioguide id and committees. Ambiguous or unmatched rows create an `unresolved` actor, are visible in the inbox, and stay out of AIX until resolved. No fuzzy guessing.
- **Relationships.** Owner codes map to `self`, `spouse`, `dependent`, `joint`. Non-self rows keep the member as actor with a 0.8 posterior-alpha discount and a relationship field.
- **Committee fit.** Sector-mapped committee jurisdictions only: Energy & Commerce, Financial Services, Armed Services, Agriculture, Commerce, Ways & Means, Finance-analogue House committees. The commerce/infrastructure jurisdiction is `PW00` (Transportation & Infrastructure), kept as a mapped code. Fit is required for index eligibility and ledger books; non-fit trades remain in the feed.
- **Timeliness.** Statutory due date is the earlier of 30 days from notification or 45 days from trade. Flag every late filing; emit an extra `late_disclosure` signal beyond 45 days with its own kind and expected move.
- **Strength.** Band midpoint through the existing value tiers, capped at 4; committee fit adds 1 to a maximum of 5.
- **Schema.** Sources get `source_id`; signals get `relationship`, `committee_fit`, `amount_low`, `amount_high`, `external_id` uniqueness per source; members and committees get their own tables; unresolved actors get a queue state.
- **Jobs.** Nightly runs House discovery after EDGAR discovery; each source has its own cursor and health counters. Backfill supports the House source with separate progress. Dry run lists House candidates without fetching PDFs.
- **Surfaces.** Signals wire groups by acceptance day; actor page shows chamber, state, committees, relationship mix; dossier shows congressional evidence with the PDF provenance. Alerts are watchlist-only, strength 4–5 and committee-fit. Ledger cohorts open only for priced, committee-fit signals.
- **Fixtures.** One synthetic-but-realistic House PTR per state, plus an encrypted fixture, a scan fixture, an ambiguous name, a late filing and a non-fit trade.
- **Policy.** Personal non-commercial use; contact User-Agent; 1 req/s; no Senate in this chapter.

## Testing Decisions

- **Two seams:** the source contract (fake House transport plus fixture PDFs) and the existing HTTP seam. Both jobs drive the same intake seam, so a fake source can exercise nightly, backfill and retry without a second House implementation.
- **Good tests** assert observable outcomes: one index request yields candidates; an encrypted fixture stores rows with relationship and band; a scan rejects `needs_ocr`; an ambiguous name queues; a rerun stores nothing twice; a non-fit trade stays out of AIX; an amendment supersedes by FILINGS.
- **PDF parsing** is tested through the document-text seam with recorded PDFs; no live network.
- **Scoring** uses descriptor fixtures to prove no lens branch, band cap and relationship discount.
- **Prior art:** `node:test` with fake transports, in-memory SQLite and fixture files, as with Form 4.
- **Safety net:** a hand-computed House row-to-signal test before any end-to-end fixture.

## Out of Scope

Senate eFD (egress-blocked), 13F, options positioning, OCR of scanned reports, paid data, member watchlists separate from issuer watchlists, redistricting.

## Further Notes

- Research: `docs/research/congress-disclosures.md`; ADR-0005 boundary still applies.
- House index rebuilds around 09:00 ET; schedule after that.
- The largest correctness risk is amendment detection; the `FILINGS` field is the only reliable signal.
- Six of the 509 sampled 2026 PTRs are encrypted differently or scans; the parser must fail typed, not silently.
- A source outage must never advance a cursor past unfetched candidates.
