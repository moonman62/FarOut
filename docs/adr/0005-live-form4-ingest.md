# ADR 0005 — Live EDGAR Form 4 as the first real source

Status: accepted (2026-12-10)

## Context

Every ranking currently rests on authored fixtures. The next chapter must prove the pipeline on real, free, structured disclosure before adding lenses. EDGAR is the only primary source that is free, machine-readable, complete and fast enough to validate end to end.

## Decision

1. **Source:** SEC EDGAR Form 4 and 4/A only. Identify with a declared contact User-Agent (`FarOut/0.2 (personal desk; <contact>)`) and pace at 1 request/second, a 10× margin under the 10/s fair-access limit. No key, no account. `data.sec.gov` needs a server-side fetch because it sends no CORS headers.
2. **Universe:** a committed, quarterly-refreshed file of ~500 liquid US tickers (S&P 500 + Nasdaq 100 snapshot) plus the watchlist, resolved to CIKs from the official `company_tickers_exchange.json`. CIK stays the join key; ticker is data, not identity.
3. **Codes:** `P` (open-market purchase) and `S` (sale) only, and only from the **non-derivative table**, so an option exercise is not counted twice. Flagged 10b5-1 sales map to `plan_exit`; grants, withholding, gifts and conversions wait. `transactionTimeliness: L` flags late filings but never drops them.
4. **Identity:** one actor per reporting-owner CIK across issuers; issuer and role live on the signal. A joint filing is one signal per transaction row, with the first reporting owner as lead actor and every additional owner stored alongside.
5. **Discovery:** per-issuer `data.sec.gov/submissions/CIK##########.json`, filtered to forms `4`/`4/A` with `acceptanceDateTime` past the cursor, pages via `filings.files[]` for backfill. `company.YYYYMMDD.idx` is the nightly safety net; `index.YYYYMMDD.json` is the fallback if `company.idx` thins. The per-form `form.idx` is currently 403 and is not relied on.
6. **Parse:** fetch the accession `index.json`, choose the raw XML (not `primaryDocument`, which may be the XSL copy), apply the v5.4 structural checks (root, document type, issuer CIK, 1–10 owners, element order, required row fields, code picklist — a hand-rolled sequence validator, not a general XSD engine), then key rows by `(accession, table, row_index)`. `schemaVersion` drifts and `aff10b5One` is absent before 2023 — parse permissively. A 403/404 on a previously seen accession is tolerated (post-acceptance deletions happen).
7. **Storage:** live data goes to a separate `data/live.db`; the fixture DB is untouched and demo mode remains one env var away. API `demo` and the UI banner derive from the DB.
8. **Ingest window:** one daily job at **23:30 ET** on weekdays, after EDGAR's nightly index starts building, with a seven-day catch-up cursor and manual `pnpm ingest` fallback. Holidays exit cheaply. Entries are next-close, so a late-evening run is harmless.
9. **Prices:** Yahoo `v8/chart` daily, browser User-Agent, cached raw OHLC plus `adjclose` and corporate-action events with a retrieval timestamp. Value the ledger on raw `close` with split-adjusted share counts; never mix adjusted and raw. Stooq is an accepted unknown for v0.2: its CSV endpoint still sits behind a JavaScript proof-of-work wall, so a missing Yahoo bar marks the day unpriced rather than reaching for another provider. Revisit if Yahoo gaps become common. A missing bar never invents a fill.
10. **Amendments:** a 4/A supersedes by `dateOfOriginalSubmission`, period, owner and rows; build from the newest non-superseded document, keep a `superseded_by` pointer, never sum. Raw XML is retained 90 days; signals and bars forever.

## Consequences

- Discovery is bounded by design; a hot microcap outside the universe is invisible unless watched.
- ~500 submissions checks per day is roughly nine minutes at 1 req/s — polite traffic, not a crawler.
- `form.idx` and `index.json` instability is absorbed by two discovery layers; a full index outage leaves submissions polling working.
- Separate DBs duplicate migrations but keep ledger provenance clean.
- `P`/`S` misses exercise-and-hold and most plan economics; that is accepted for v0.2.
- Yahoo is unofficial and has no SLA; the cache and unpriced days make an outage visible rather than silently wrong.
- Joint filings collapse corroboration to the lead owner; owner arrays keep the evidence.
