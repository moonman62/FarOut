# Agent notes

## Run

```
pnpm seed         # demo fixtures into data/farout.db
pnpm start        # http://127.0.0.1:8787 (live default; FAROUT_MODE=demo for fixtures)
pnpm test
pnpm smoke
pnpm contact --email=you@example.com  # the one SEC contact; ingest refuses while unset
pnpm universe     # live: resolve universe + watchlist to CIKs, mark vanished names delisted
pnpm universe:dry # the same without writing
pnpm ingest       # live: polite EDGAR discovery pass for the active universe + watchlist, then prices, snapshot and ledger
pnpm ingest:dry   # the same window, lists what would be fetched, writes nothing (no prices, no ledger)
pnpm ingest:resume # clear a 403/429 cooldown and resume from the cursors
pnpm backfill     # live, manual: 12 months of Form 4 history as calibration only
pnpm backfill:dry # the same walk, counts what would be fetched, stores nothing
pnpm backfill:report # print role-prior evidence and its biases, no network
pnpm prices       # live: cache one Yahoo chart file per active ticker; delisted names are skipped
pnpm ledger       # read-only success verdict against the ADR-0006 thresholds
pnpm filings:retry <accession>  # re-open one rejected filing after a fix
pnpm schedule     # register the nightly 23:30 ET Windows task; :show / :unregister manage it
pnpm nightly      # run the nightly wrapper once now, windowless
```

Operator procedures live in `docs/RUNBOOK.md` (throttle recovery, rejections, unpriced days,
`partial` nights, the verdict, stopping the task). `pnpm schedule:show` prints the task definition
without registering it.

The backfill is for calibration before go-live and creates no ledger pick or cohort. It keeps its
own progress (`backfill_progress`), so the nightly cursor stays on its seven-day window; an
interrupted run resumes at the unfinished page and `--restart` clears progress. Delisted universe
names are walked, pre-2023 filings without a 10b5-1 flag parse, and 403/404 on a re-offer is a
tolerated deletion. Read `docs/live/backfill.md` before running it; the survivorship and amendment
biases are written to `data/backfill/notes.md` and `GET /api/v1/calibration`.

Run `pnpm universe` against a live database before the first ingest. It reads the committed `data/universe.txt`, resolves through the official SEC exchange file and reports unmatched names; dry run first when editing the file. Discoveries, prices and later stages read active universe rows only. A scheduled ingest exits before any SEC call on a weekend or exchange holiday; `--date=YYYY-MM-DD` pretends it is that New York day.

Unset `FAROUT_MODE` selects `data/live.db`, the live banner and an empty desk until `pnpm ingest` runs; `FAROUT_MODE=demo` selects the seeded fixture desk. Live and demo never share rows. `FAROUT_DB` overrides the path when set. Node ≥ 22.5 is required (`node:sqlite`). No `pnpm install` needed; there are no dependencies.

## Layout

- `src/router.js` is hand-rolled; add routes in `src/routes/*.js` and register in `src/routes/index.js`.
- All SQL belongs in `src/repo.js`. Pure math belongs in `src/scoring.js` and must stay I/O-free.
- `src/config.js` holds every tunable constant and both allowed kind catalogues. Changing a weight means bumping `METHODOLOGY_VERSION`. `FAROUT_MODE` and the per-mode DB paths live here too.
- `src/prices.js` is the paced, cached Yahoo daily transport and split maths; price SQL lives in `src/repo.js`.
- `src/backfill.js` is pure submissions-page selection; `src/run-backfill.js` and `src/calibration.js` are the calibration job and its role evidence. Backfilled rows carry `calibration` and never create a ledger row.
- `src/db.js` opens a database for one mode, applies schema migrations and stamps `demo`/`source`/`as_of` metadata. Payloads read those meta values; never hardcode them.
- `public/` is a no-build ESM SPA. Views live one-per-file under `public/views/`; `app.js` routes. No framework, no bundler.
- Fixtures come from `scripts/seed.js`; keep it deterministic.

## Conventions

- Money in USD numbers, dates ISO `YYYY-MM-DD`, timestamps ISO-8601 UTC, percentages as decimals unless named `_pct`.
- JSON keys snake_case. DB columns snake_case. JS functions camelCase.
- Every score payload carries `components` and `methodology_version`; never return a bare number.
- New signal kind ⇒ add to `config.KINDS` with lens, half-life, expected move, then cover it in tests.
- UI text is sentence case. No template engine, no `innerHTML` with unsanitised data.
- Timestamps are computed from a single `now` passed into scoring so tests are stable.

## Local rules

- Bind loopback. Never log the API key.
- Keep the demo disclaimer in `meta`, page footer and briefs.
- `pnpm test` must pass before commit; the suite covers scoring invariants, API contracts, seed integrity and path traversal.

## Agent skills

### Issue tracker

Issues and specs are markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles, label strings unchanged. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. Glossary at `GLOSSARY.md`, ADRs in `docs/adr/`. See `docs/agents/domain.md`.

