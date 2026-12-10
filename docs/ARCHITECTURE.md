# Architecture

## Shape

Single Node.js process, zero runtime dependencies, SQLite via the built-in `node:sqlite`.

```
browser (vanilla ESM SPA) ─┐
                           ├─ HTTP :8787 ─ routes ─ scoring ─ SQLite (data/farout.db or data/live.db)
AI agent (JSON + API key) ─┘
```

`FAROUT_MODE` (`demo` default, `live` explicit) picks the database. Live and demo are separate files with separate metadata; no row crosses. Demo keeps the `aix-1` fixture cache, live opens empty until ingest.

## Layers

- `src/server.js` — process entry: config, DB open, router, static files, graceful shutdown.
- `src/db.js` — mode-aware open, additive migrations, database metadata (`demo`, `source`, `as_of`, methodology).
- `src/router.js` — method+path dispatch with `:param` capture; no framework.
- `src/routes/` — one module per surface: `pages`, `issuers`, `signals`, `actors`, `opportunities`, `watchlist`, `alerts`, `notes`, `filings`, `agent`, `system`.
- `src/repo.js` — all SQL. Routes never build SQL strings.
- `src/scoring.js` — pure functions: signal quality, recency, edge, corroboration, issuer index. No I/O, deterministic, unit-tested.
- `src/form4.js` — pure Form 4 XML parser: non-derivative `P`/`S` rows or a typed rejection. No I/O.
- `src/filings.js` — inbox store: one row per fetched accession with parse state, signals written idempotently.
- `src/universe.js` — parse the committed ticker snapshot, resolve it and the watchlist to SEC CIKs, mark vanished names delisted. Dry-run capable.
- `src/prices.js` — paced browser-UA Yahoo daily transport, raw-bar cache, unpriced-day marking and split maths. No network in tests.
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

Live ingest flow (tickets 03–05): `raw XML → form4.parse (non-derivative P/S only, all owners) → filings_inbox state + signal rows → supersession → scoring`. A parse failure is an inbox rejection with a reason; it never aborts the run.

## Failure modes

- Missing demo DB → server explains to run `pnpm seed`.
- Empty live DB → server starts, shows a live banner and explains `pnpm ingest`; it is not an error.
- Existing DB without live columns → additive migration runs on open; fixture semantics are unchanged.
- Yahoo bar absent or throttled → the day is recorded in `price_unpriced_days`, shown in the desk meta and never filled with an older close; a same-day rerun reuses the cache.
- Corrupt key file → regenerated with a warning; existing agent clients must re-read the key.
- Port busy → clear error and `FAROUT_PORT` guidance.
- Seed is idempotent: deletes and re-inserts the demo universe.

## Scaling path

Single-node SQLite is right for local use to ~100k signals. Beyond that: Postgres behind the same repo interface, score snapshots for rank caching, and a job runner for adapters. The API contract does not change.
