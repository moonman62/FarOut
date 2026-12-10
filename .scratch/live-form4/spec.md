Status: ready-for-agent

# Spec — live insider asymmetry (v0.2)

## Problem Statement

The desk ranks issuers on 70 authored signals. Nothing about an AIX score can be trusted until the signals are real, and the thesis is unfalsifiable until picks are recorded before outcomes. As the operator, I need real Form 4 insider activity on a bounded universe, scored with live inputs, feeding a forward paper ledger whose rules were fixed before the data arrived. I also need the demo desk to survive untouched, and the agent API to tell live from demo at a glance.

## Solution

A nightly, polite EDGAR Form 4 ingest for a committed liquid universe plus the watchlist, parsed from raw XML into sourced signals, scored under AIX-2, and evaluated by an append-only paper ledger with pre-registered rules. Live data lives in its own database; the UI and API surface `source` and `as_of`, a filings inbox for rejects and amendments, and long/short paper books with their outcome history.

## User Stories

1. As the operator, I want ingest restricted to a committed universe plus my watchlist, so that a nightly run stays small and relevant.
2. As the operator, I want only non-derivative `P` and `S` transactions turned into signals, so that grants and option exercises do not masquerade as open-market flow.
3. As the operator, I want every signal to link its accession and raw XML, so that I can check the primary filing in one click.
4. As the operator, I want the acceptance timestamp used as observed time and the transaction date as informed time, so that lag is honest.
5. As the operator, I want flagged 10b5-1 sales classified as plan exits, so that routine sales are not read as conviction.
6. As the operator, I want late filings flagged but kept, so that a tardy disclosure still counts.
7. As the operator, I want a Form 4/A to replace the rows it restates and to keep a superseded pointer, so that amendments never double count.
8. As the operator, I want a deleted accession tolerated without crashing the run, so that post-acceptance corrections are not fatal.
9. As the operator, I want a per-issuer cursor so that reruns are idempotent and only new filings are fetched.
10. As the operator, I want a seven-day catch-up after downtime, so that a missed night heals.
11. As the operator, I want every fetched filing to appear in an inbox with parse state and rejection reason, so that silence is explainable.
12. As the operator, I want joint filings to stay one event with all owners listed, so that corroboration is not inflated.
13. As the operator, I want person-level actor identity keyed by owner CIK, so that an insider's history follows them across issuers.
14. As the operator, I want strength derived from transaction value, role and clustering, so that materiality is not authored.
15. As the operator, I want crowding inferred from realized drift and repeat filings, so that the score needs no coverage feed.
16. As the operator, I want actor alpha shrunk toward a role prior until evidence accumulates, so that a first-time insider is neither trusted nor ignored.
17. As the operator, I want two unlevered paper books, bullish long and bearish short, so that both directions are measured.
18. As the operator, I want picks entered at the next close with 15 bps costs, so that the ledger cannot look ahead.
19. As the operator, I want 5-day and 20-day cohorts for every signal, so that alpha has an unbiased outcome source.
20. As the operator, I want excess return versus SPY and the sector ETF, plus IC and drawdown, so that results are not flattered by beta.
21. As the operator, I want an unpriced day recorded and excluded rather than filled, so that a price outage is visible.
22. As the operator, I want the 60-day success read and 120-day kill rule computed from the ledger, so that the verdict is mechanical.
23. As the operator, I want a live banner, `source` and `as_of` on every payload, so that I always know what I am reading.
24. As the operator, I want a one-variable switch to demo mode, so that the authored desk stays reproducible.
25. As the operator, I want high-strength live signals on watched names to alert once per issuer per day, so that the inbox stays useful.
26. As the operator, I want a dashboard line for ingest health and last successful run, so that a silent failure is obvious.
27. As the operator, I want a 12-month Form 4 backfill for calibration only, so that priors and half-lives have data without contaminating the ledger.
28. As an agent, I want live payloads marked `demo: false` with `as_of`, so that I can date a brief.
29. As an agent, I want read-only ledger endpoints for books, cohorts and outcomes, so that I can reason about the scoreboard.
30. As an agent, I want briefs to state unpriced days, superseded filings and thin actor evidence in `unknowns`, so that I hedge correctly.
31. As the operator, I want a universe refresh to map tickers to CIKs and keep CIK as the key, so that ticker reuse cannot corrupt history.
32. As the operator, I want the job to exit cheaply on holidays and weekends, so that scheduled runs are quiet.
33. As the operator, I want a manual job command and a safe dry run, so that I can test changes before a scheduled night.
34. As the operator, I want raw XML pruned after 90 days while signals, bars and ledger persist, so that storage stays bounded without losing evidence of record.

## Implementation Decisions

- **Modes.** `FAROUT_MODE` (`live` default after setup, `demo` explicit) selects the database. `demo` and `as_of` derive from DB metadata, not constants. Live scoring uses `aix-2`; the fixture DB stays on `aix-1`. Payloads carry the selected version.
- **New modules.** A Form 4 parser (XML + context → signal rows or a typed rejection), an ingest job (discovery → fetch → parse → store → price → snapshot → cohorts → outcomes), a ledger engine (pure book/cohort/outcome maths), a price cache, and a universe refresh. All are called from one job entry, `runDaily`, with injected `sec` and `prices` transports plus a clock.
- **Transports.** Narrow interfaces: submissions by CIK, accession directory/XML, daily company index by date, and daily bars by ticker. The real implementations enforce the contact User-Agent, a 1 req/s pace and exponential backoff; tests inject fakes.
- **Schema additions.** Signals gain `source`, `as_of`, `superseded_by`, `row_key`, `co_owner_json`, `accession`, `table`, `row_index`, `document_type`, `plan_flag`, `timeliness`, `raw_path`; `crowding` and `strength` become derived for live rows. New tables: `ingest_runs`, `ingest_cursors`, `filings_inbox`, `price_bars`, `daily_ranks`, `cohorts`, `paper_books`, `paper_positions`, `outcomes`, `universe`, `actor_roles`. Demo rows default `source = 'demo'`.
- **Parser rules.** Non-derivative table only; codes `P` and `S`; one row per `(accession, table, row_index)`; all reporting owners retained, first owner is lead actor; missing `aff10b5One` tolerated; `transactionPricePerShare` may be absent, and for `P`/`S` falls back to the day's close with a recorded fallback flag.
- **Amendments.** Match on `dateOfOriginalSubmission`, period, owner and row key; newest non-superseded document wins; the original is retained.
- **Scoring.** AIX-2 exactly as ADR-0007: value/role strength, drift/repeat crowding, shrunk posterior alpha, P 21 / S 24 / cluster 18 half-lives, 5%/4% expected moves. Signals with no entry price stay out of the index.
- **Ledger.** ADR-0006 exactly: two books, top 10 at ≥58, next-close entry, 5/20-day horizons, 15 bps, SPY and sector benchmarks, append-only, unpriced excluded, 60-day read, 120-day kill.
- **API.** Add `source`, `as_of`, `demo` to every live payload; add `GET /api/v1/ledger`, `/ledger/books`, `/ledger/cohorts`, `/api/v1/ingest/status`, `/api/v1/filings`; watchlist alerts fire from ingest.
- **UI.** Live banner replaces the demo banner in live mode; add a Ledger page (books, cohorts, success read), a Filings inbox, and an ingest status strip. Demo mode keeps today's pages.
- **Universe.** Committed ticker file refreshed quarterly; resolution to CIKs via the official exchange file; delisted names stop receiving prices rather than carrying a last close.
- **Retention.** Raw XML 90 days; signals, bars, ledger and inbox forever; corrections append.

## Testing Decisions

- **One new seam:** `runDaily` with fake `sec`, `prices` and clock. Recorded fixture filings — normal, joint, plan-flagged, late, amendment, withdrawn, malformed — drive assertions on discovery, parse rejects, supersession, cursors, snapshots, cohorts and outcomes through one call.
- **Existing seam:** `createApp` against a seeded live DB covers `source`/`as_of`/`demo`, live-only endpoints, and demo/live isolation.
- **Good tests** assert observable behaviour through those seams: a rerun writes no duplicate rows, a 4/A collapses its original, an unpriced day excludes a cohort, a holiday run exits without fetching. No tests of internal helpers or transport internals.
- **Failure fixtures** cover 403/404 on a seen accession, absent XML, absent price, and a clock crossing midnight.
- **Prior art:** the existing `node:test` suites use in-memory SQLite and an ephemeral server; the job suite follows that pattern, with fixtures under `test/fixtures` and never a live SEC call.
- **Safety net:** the ledger maths gets exact-unit assertions on a hand-computed book before any fixture end-to-end test.

## Out of Scope

13F, congressional and options lenses; multi-user or hosting; execution and brokerage; an intraday feed; a backtest UI; ML ranking; futures, shorts beyond the paper book, or leverage; mobile apps; paid price or coverage providers.

## Further Notes

- The feasibility research (`docs/research/live-form4-feasibility.md`) carries the verified endpoint shapes, rate rules and edge cases; ADR-0005, 0006 and 0007 are normative.
- Build order should put the parser and store before the ledger, and the backfill before go-live, so the ledger never starts on missing history.
- Known unknowns to revisit: `index.YYYYMMDD.json` permanence, Stooq access, Yahoo tolerance, pre-2023 schemas, and Yahoo's terms.
- Stooq stays an accepted unknown for v0.2: the CSV endpoint still sits behind a JavaScript proof-of-work wall and returned `Access denied` after solving it, so the cost of a headless client is not justified while Yahoo covers the ledger. The price cache marks a missing Yahoo bar unpriced rather than reaching for Stooq; revisit if Yahoo gaps become common.
- The `.scratch/review/*.diff` files are retained review artifacts: they are the diffs the v0.2 reviews were run against, kept beside this spec so a finding can be re-read in place. They are not regenerated.
- The existing demo suite must stay green throughout; live work lands behind mode selection, not by rewriting fixtures.
