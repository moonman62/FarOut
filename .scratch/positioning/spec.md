Status: ready-for-agent

# Spec — positioning lens

## Problem Statement

FarOut covers what informed people did, but not where the book is leaning. Short interest and options positioning are the market's own asymmetric bets: one is published on a seven-day statutory lag, the other is a daily print most readers never normalize. As the operator, I need both as sourced signals with explicit publication dates, thresholds and corroboration rules, so positioning can lift an issuer without single-handedly putting it in a book.

## Solution

Two structural sources behind the existing contract: FINRA consolidated short interest on its official publication cycle, and OCC daily per-symbol put/call volume plus contract open interest for a skew proxy. Signals fire only on threshold, carry publication and settlement dates, use short half-lives and a 0.7 provenance floor. Positioning is index-eligible alone, book-eligible only with same-direction corroboration or AIX ≥ 72, and alerts only on the watchlist.

## User Stories

1. As the operator, I want short interest from the official FINRA cycle, so that the print's settlement and publication dates are the rule's, not mine.
2. As the operator, I want the seven-day publication lag carried on the signal, so that a stale print never scores as fresh.
3. As the operator, I want surge and drop signals gated on change versus the prior cycle, float share and days-to-cover, so that noise does not fire.
4. As the operator, I want the `999.99` days-to-cover sentinel and zero average volume handled as explicit states, so that they never distort a rank.
5. As the operator, I want class shares keyed by CIK, so that `BRKA` and `BRK.B` resolve to the same issuer.
6. As the operator, I want unusual call and put volume defined against the 20-day median with rising open interest, so that raw mega-cap volume does not dominate.
7. As the operator, I want a skew proxy from put/call open interest by moneyness against spot, so that direction is evidenced, not just total activity.
8. As the operator, I want positioning signals to use short half-lives, so that a week-old options print is history.
9. As the operator, I want positioning index-eligible alone but book-eligible only with corroboration or AIX ≥ 72, so that one print never owns a book slot.
10. As the operator, I want cohorts for every priced positioning signal so the lens is measurable either way.
11. As the operator, I want watchlist-only alerts at strength 4–5.
12. As the operator, I want a publication-day cursor so the FINRA source pulls once per cycle.
13. As the operator, I want the OCC pull after the close at one request per second.
14. As the operator, I want quiet names to emit nothing and the raw file digest retained, so the index stays clean.
15. As the operator, I want a twelve-month short-interest backfill, calibration-only.
16. As the operator, I want options forward-only because no free history exists.
17. As the operator, I want source health separated, so a FINRA outage differs from OCC.
18. As the operator, I want positioning evidence in the feed and dossier with dates and provenance, so the read is checkable.
19. As an agent, I want settlement date, publication date, ratio and days-to-cover on the payload, so a brief can date the claim.
20. As the operator, I want an empty or malformed cycle to fail closed without advancing the cursor.
21. As the operator, I want OFF-exchange weekly summary explicitly out of scope, so the first version stays finishable.
22. As the operator, I want the desk to show the positioning lens with the same measured-tape system.
23. As the operator, I want attribution for FINRA and OCC in the source docs.
24. As the operator, I want class-share and ETF edge cases covered by fixtures.
25. As the operator, I want the corroboration gate proven by test, not implied.

## Implementation Decisions

- **Sources:** `finra-short` (POST to `api.finra.org`, async S3 result, CSV bytes) and `occ-options` (per-symbol volume and series open interest, plus spot from the price cache). Both personal non-commercial; attribution in `docs/SOURCES.md`.
- **Cadence:** FINRA discovery derives the next official publication date from the settlement calendar and pulls once; OCC runs after the close. Each has its own cursor and health.
- **Publication semantics:** `informed_at` is settlement date (FINRA) or prior close (OCC); `observed_at` is the publication timestamp; a required `publication_date` column mirrors the observed day for scoring.
- **Thresholds:** short surge/drop needs ≥ 20% change against the prior cycle, short ≥ 0.5% of float and days-to-cover ≥ 2. Options needs volume ≥ 4× the 20-day median, open interest rising, and at least 500 contracts. Quiet names emit nothing.
- **Kinds:** add `unusual_put_volume`; reuse `short_interest_surge`, `short_interest_drop`, `options_skew_bullish`, `options_skew_bearish`, `unusual_call_volume`.
- **Strength:** a new descriptor `ratio_tiers` strength model maps threshold multiples to 1–5.
- **Scoring:** no actor, provenance floor 0.7, half-lives 10d short / 8d options, expected move 6–7%. Crowding carries the penalty.
- **Eligibility:** new rule `corroborated_or_high`: index alone; book only with same-direction corroboration or AIX ≥ 72.
- **Schema:** signals gain `publication_date`, `settlement_date`, `ratio`, `days_to_cover`; source files hashed and retained 90 days.
- **Ledger:** cohorts for priced signals; books use the corroboration rule.
- **Alerts:** watchlist only, strength 4–5, threshold signal only.
- **Surfaces:** positioning lens in the wire and dossier, with dates, ratio and attribution; source health line.
- **Backfill:** FINRA twelve months by cycle, calibration-only; options forward-only.

## Testing Decisions

- **Seam:** the source contract with fake FINRA/OCC transports and recorded CSV/JSON fixtures; the HTTP seam for surfaces.
- Tests assert: cycle scheduling, late-print scoring, sentinel handling, class-share mapping, threshold silence, corroboration book gate, one alert per issuer/day.
- No live network in suite; `pnpm house:probe` pattern gains `pnpm finra:probe` and `pnpm occ:probe`.
- Prior art: source-jobs and congress tests.

## Out of Scope

Off-exchange weekly summary, CBOE ratio CSVs, paid exchange detail, option-level flow attribution, intraday, ETF creation data, dark-pool prints.

## Further Notes

- Research: `docs/research/positioning-data.md`.
- FINRA flattens class shares; CIK is the key. `999.99` and zero ADV are states.
- OCC terms unread behind Cloudflare; treat as personal use until confirmed.
- Skew proxy is fragile; if OI coverage is thin, emit volume signals only and mark skew unavailable.
