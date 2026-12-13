# Architecture

## Shape

Single Node.js process, one pinned runtime dependency (`pdfjs-dist`, isolated behind the document-text seam), SQLite via the built-in `node:sqlite`.

```
browser (vanilla ESM SPA) ─┐
                           ├─ HTTP :8787 ─ routes ─ scoring ─ SQLite (data/farout.db or data/live.db)
AI agent (JSON + API key) ─┘
```

`FAROUT_MODE` (`live` default, `demo` explicit) picks the database. Live and demo are separate files with separate metadata; no row crosses. Demo keeps the `aix-1` fixture cache, live opens empty until ingest.

## Layers

- `src/server.js` — process entry: config, DB open, router, static files, graceful shutdown.
- `src/db.js` — mode-aware open, additive migrations, database metadata (`demo`, `source`, `as_of`, methodology).
- `src/router.js` — method+path dispatch with `:param` capture; no framework.
- `src/routes/` — one module per surface: `pages`, `issuers`, `signals`, `actors`, `opportunities`, `watchlist`, `alerts`, `notes`, `filings`, `ingest`, `ledger`, `calibration`, `system`.
- `src/repo.js` — all SQL. Routes never build SQL strings.
- `src/scoring.js` — pure functions: signal quality, recency, edge, corroboration, issuer index. No I/O, deterministic, unit-tested.
- `src/form4.js` — pure Form 4 XML parser: non-derivative `P`/`S` rows or a typed rejection. No I/O.
- `src/short-interest.js` — pure FINRA cycle mapping: quoted-safe CSV, the prior-cycle comparison, the change/float/cover floors and the sentinel and zero-ADV cover states. No I/O.
- `src/finra.js` — the FINRA short-interest domain: the Rule 4560 settlement/publication calendar, due-cycle selection, raw-result validation and the paced async bulk transport.
- `src/options-signals.js` — pure OCC classification: the 20-session median, volume and contract floors, and the moneyness skew proxy with its own typed unavailability reason.
- `src/sources/contract.js` — the source contract: descriptor fields, loud registration validation, the eligibility-rule registry and the source registry.
- `src/sources/form4.js` — the EDGAR Form 4 adapter: submissions and company-index discovery, raw XML fetch, parser dispatch, store.
- `src/sources/finra.js` — the FINRA adapter: publication-cursor discovery, the exchange-file alias lookup for class shares, store and calibration pricing hook.
- `src/sources/occ.js` — the OCC adapter: one paced per-symbol fetch with a raw cache, volume and open-interest parsing, signal store and the spot price hook.
- `src/sources/house-ptr.js` — the House Clerk PTR adapter: one index read per run, `P` rows past the DocID cursor, re-resolving every printed filer at store time. It registers `committee_fit` at import.
- `src/sources/index.js` — the one registration point for sources; jobs list it.
- `src/document-text.js` — the PDF text seam over `pdfjs-dist`: positioned text items, typed errors for an encrypted or malformed document, and no text for a scan. The only runtime package lives here.
- `src/house.js` — House Clerk domain: index and member-list URLs and parsing, the paced transport, the per-Document PDF URL.
- `src/members.js` — the official member list and committees, refreshed at most daily or on demand.
- `src/identity.js` — exact official-list filer matching, the unresolved actor and inbox identity queue, and manual promotion.
- `src/zip.js` — the narrow single-entry ZIP reader the index archive needs.
- `src/intake.js` — the one source-agnostic intake seam: fetch bytes, raw name and hash, parser dispatch, store or tolerated deletion, typed outcome. No assumed CIK or format.
- `src/outcome.js` — the one outcome→report classification shared by nightly, backfill and retry.
- `src/filings.js` — inbox store: one row per fetched accession with parse state, signals written idempotently.
- `src/alerts.js` — live watchlist rule: one append-only alert per ticker and observed day, recounted from stored rows inside the ingest transaction.
- `src/ledger.js` — pure ledger rules: eligibility, book selection, signed net return, excess, hit, IC, drawdown. No I/O.
- `src/ledger-run.js` — the transactional ledger day and the raw metrics read.
- `src/ledger-read.js` — read model over the engine: rules version, counts, metrics, thin-labelled success read, kill clock, book and cohort rows.
- `src/market-calendar.js` — pure New York market calendar: weekends and observed exchange holidays.
- `src/sec.js` — paced SEC transport: declared User-Agent, submissions JSON, raw accession XML, bounded retries.
- `src/discovery.js` — pure selection of new `4`/`4/A` filings by cursor and seven-day floor.
- `src/company-index.js` — pure parsing of the daily company index and its JSON fallback; the post-submissions safety net.
- `src/run-daily.js` — the single-flight ingest job: cheap exit, one `source:<id>` stage per source, store, cursor, run record.
- `src/ingest.js` — the `pnpm ingest` entry: option parsing, contact check, transport wiring, dry run, resume and exit code.
- `src/ingest-status.js` — health payload: overall health, per-source health, last run, last success, last bad night, counts, current errors.
- `src/universe.js` — parse the committed ticker snapshot, resolve it and the watchlist to SEC CIKs, mark vanished names delisted. Dry-run capable.
- `src/prices.js` — paced browser-UA Yahoo daily transport, raw-bar cache, unpriced-day marking and split maths. No network in tests.
- `src/floats.js` — the SEC shares-outstanding float proxy refresh: company-concept parsing, the 30-day cache and the unknown stays named.
- `src/retention.js` — raw-XML retention: prunes past 90 days unless an open cohort or pick still cites the document.
- `src/rotating-log.js` — bounded rotating nightly log (size cap, kept generations).
- `src/contact.js` — the single declared SEC contact and its User-Agent; jobs refuse before any network call while unset.
- `src/backfill.js` — pure twelve-month window and submissions-history page selection.
- `src/run-backfill.js` — the manual calibration backfill: per-issuer page resume, chunked history pricing, no ledger rows.
- `src/backfill-notes.js` — writes the calibration run's operator notes, including the recorded biases.
- `src/calibration.js` — role evidence, the pre-go-live calibration read and the recorded survivorship/amendment biases.
- `src/dossier.js` — assembles issuer views and agent briefs from repo rows plus scores.
- `src/auth.js` — API key check, loopback bootstrap, rate limit.
- `src/schema.sql` — DDL, applied idempotently at open.
- `scripts/seed.js` — deterministic fixture generator (pure PRNG, fixed seed).

## Key decisions

- **Scores are computed, never stored.** Every score carries its component breakdown and the methodology version. Changing weights re-ranks immediately; no backfill job, no stale caches.
- **SQL is confined to `repo.js`.** Scoring and routes stay testable.
- **Static SPA, no build step.** `public/` is served as-is; hash routing keeps deep links server-agnostic.
- **API-first.** The UI calls the same endpoints an agent calls, with the same auth. No private internal endpoints.
- **Local loopback only by default.** Binds `127.0.0.1`; key bootstrap is loopback-gated.

## Request path

1. Router matches; unknown path falls through to static, then to the SPA shell for page routes.
2. `/api/v1/*` requires `X-API-Key` (or `?key=`) and passes the rate limiter.
3. Route parses/validates query, calls repo and scoring, returns JSON with `source`, `as_of`, `demo` and `methodology_version`, all read from the selected database's metadata.
4. Errors are JSON `{ error: { code, message } }` with correct status; unexpected errors are logged without stack leakage.

## Data flow for a score

`signals → quality (strength × provenance × actor alpha) → recency decay → lag value → corroboration bonus → crowding penalty → edge remaining → AIX + reasons`

Signals older than three half-lives are excluded from the index but remain visible in history.

Live ingest flow (tickets 03–05): `active universe + watchlist → submissions JSON past the cursor (seven-day floor) → accession raw XML → form4.parse (non-derivative P/S only, all owners) → filings_inbox state + signal rows → cursor advance → supersession → scoring`. A parse failure is an inbox rejection with a reason and still advances the cursor; a 403/404 on a fetched accession is tolerated; a transport failure leaves the issuer's cursor where it was. A weekend or exchange holiday makes no SEC request at all. `--dry-run` lists the window and writes nothing.

House discovery flow (ticket 03): `one GET of the year's FD.zip index → XML rows → P originals only → DocID past the per-year, per-class cursor → candidates (an unmatched filer stays a candidate and is queued) → the same intake seam`. Empty, truncated or malformed index ⇒ the stage fails and no cursor moves. The store re-resolves the PDF's printed filer against the official list; an unresolved actor keeps its rows visible but out of AIX until a manual promotion.

Transaction nests through savepoints, so `runDaily` can wrap a cursor advance and `storeFiling` (which opens its own transaction) per filing without a "transaction within a transaction" error.

Calibration backfill flow (tickets 09, 11): `every source through the same intake seam → EDGAR submissions pages (delisted universe names included), House annual index pages and FINRA publication cycles, window-filtered → the source's optional pre-store price hook requests explicit Yahoo chunks around each trade date → accession XML/JSON or PDF → store with calibration flags → per-page or per-cycle progress → role evidence`. The FINRA walk goes oldest first and re-fetches a pruned prior before comparing, or skips the cycle with a reason. It never calls the ledger. A completed issuer, page or cycle is skipped on a rerun; an incomplete page is replayed, and an accession that answers 403/404 is a tolerated deletion. The backfill's own cursor keeps the nightly seven-day floor intact, and the nightly price pass skips calibration rows so the evidence a completed run reported stays put.

## Failure modes

- Missing demo DB → server explains to run `pnpm seed`.
- Empty live DB → server starts, shows a live banner and explains `pnpm ingest`; it is not an error.
- Weekend or exchange holiday → the run records a `skipped` row and returns before any transport call.
- No resolved universe → the run skips and points at `pnpm universe`; it does not guess CIKs.
- An issuer fetch fails → the run is `partial` or `failed`, the error is on the run and the status payload, and that issuer's cursor stays put for the next run.
- A source discovery fails → only that source's stage is `failed`; other sources still discover and store, the run is `partial`, and the failed source's cursors stay put. Every source failing discovery makes the run `failed`.
- Existing DB without live columns → additive migration runs on open; fixture semantics are unchanged.
- Yahoo bar absent or throttled → the day is recorded in `price_unpriced_days`, shown in the desk meta and never filled with an older close; a same-day rerun reuses the cache.
- Corrupt key file → regenerated with a warning; existing agent clients must re-read the key.
- Port busy → clear error and `FAROUT_PORT` guidance.
- Seed is idempotent: deletes and re-inserts the demo universe.

## Scaling path

Single-node SQLite is right for local use to ~100k signals. Beyond that: Postgres behind the same repo interface, score snapshots for rank caching, and a job runner for adapters. The API contract does not change.
