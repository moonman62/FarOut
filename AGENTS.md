# Agent notes

New here, or taking over: read `HANDOVER.md` first — open work, gates and the traps that bite silently.

## Run

```
pnpm start        # live desk, http://127.0.0.1:8787
pnpm seed         # demo fixtures into data/farout.db
FAROUT_MODE=demo pnpm start
pnpm check        # syntax + full suite; the pre-commit hook runs it
pnpm smoke
pnpm ui:probe     # headless routes, both themes and widths, screenshots
pnpm doctor       # read-only go-live checks: aliases, float coverage, dates
pnpm members:probe # read-only check of the live member list
pnpm house:probe  # read-only index + one PTR parse
pnpm finra:probe  # read-only FINRA cycle fetch and hash
pnpm occ:probe    # read-only OCC volume + series parse for one symbol
pnpm comex:probe  # read-only COMEX stock workbook + notice report parse
pnpm cot:probe     # read-only CFTC archive with the cohort lines it implies
pnpm cot:backfill  # prior years of the cohort archive, until the observation floor is met
pnpm ocr           # read the needs_ocr backlog with local tesseract + pdftoppm
pnpm contact --email=you@example.com
pnpm universe     # live first: resolve universe + watchlist to CIKs
pnpm ingest       # polite EDGAR pass, then prices, snapshot and ledger
                  # `pnpm ingest --source=<id>` runs only that source and ignores the closed-market guard
pnpm members:refresh # refresh the official member list and committees now
pnpm resolve --actor=<id> --bioguide=<id> # promote a queued unresolved filer
pnpm backfill     # 12 months of history, calibration only
pnpm ledger       # read-only verdict
pnpm schedule     # register the 23:30 ET nightly task
```

Command semantics, recovery and go-live order live in `docs/RUNBOOK.md` and `docs/live/backfill.md`.
`docs/DESIGN.md` is normative for the interface.

## Visual work

- Load the `frontend-design` skill before choosing a direction.
- Prototype 2–3 structurally different directions on a `prototype/<name>` branch, screenshot them, and get approval before touching production UI.
- Merge only the validated decision; prototype branches stay off `main`.
- Day is default, night is a persisted toggle. Colour encodes data: ember critical/hot, cobalt measure/high, green-red direction and drift, ash ambient.
- Pages open on data: header count, no headlines or standfirsts. The front door is the one exception — it opens on one `h1` sentence and then data; see `docs/DESIGN.md` rule 1.

## Layout

- `src/router.js` is hand-rolled; add routes in `src/routes/*.js` and register in `src/routes/index.js`.
- All SQL belongs in `src/repo.js`; a caller asks for a named read in `src/reads.js` rather than composing statements. `scripts/check-syntax.js` fails a script that keeps its own SQL. The seeder and the e2e inspector are the named exemptions. Pure math belongs in `src/scoring.js` and stays I/O-free.
- DDL is `src/schema.sql`; migrations are column maps in `src/db.js` and must move with it. A new column belongs in both.
- `src/metals.js` is the one record per traded metal (root, workbook, market, wording); adding a metal is a row there plus a spec note. `src/config.js` holds tunables and both kind catalogues; a weight change bumps `METHODOLOGY_VERSION`.
- `src/db.js` opens a mode database and stamps `demo`/`source`/`as_of`; payloads read those, never hardcode them.
- Sources are modules behind `src/sources/contract.js`: descriptor plus discover/fetch/parse/store, registered in `src/sources/index.js`. Add a source there and in the descriptor's allowed kinds; never edit the jobs or branch on a source id in scoring.
- `src/intake.js` is source-agnostic: it writes bytes by the source's declared document kind and dispatches that source's parser. A document with no text layer stores as `needs_ocr`; `src/outcome.js` owns how every outcome counts.
- Cursors are caller-side and keyed `(source_id, subject)`. A subject need not be a CIK.
- `public/` is a no-build ESM SPA; one view per file under `public/views/`, `app.js` routes. No framework.
- Fixtures come from `scripts/seed.js`; keep it deterministic.

## Conventions

- Money in USD numbers, dates ISO `YYYY-MM-DD`, timestamps ISO-8601 UTC, percentages as decimals unless `_pct`.
- JSON and DB keys snake_case; JS functions camelCase.
- Every score payload carries `components` and `methodology_version`.
- New signal kind ⇒ add to `config.KINDS` with lens, half-life and expected move, then test it.
- UI text is sentence case. No `innerHTML` with unsanitised data.
- Timestamps come from a single injected `now` so tests are stable.
- Write files with the write and edit tools. On Windows `Set-Content -Encoding utf8` prepends a BOM and `-replace` does not expand backticks, so both bite silently. `Get-Content`/`Set-Content` also read UTF-8 as cp1252 and write it back doubled; `node scripts/unmojibake.mjs <file>` reverses one round.

## Local rules

- Bind loopback. Never log the API key.
- Run `pnpm doctor` before a go-live change; an unknown input must be surfaced, not skipped silently.
- Keep the demo disclaimer in `meta`, footer and briefs.
- `pnpm check` must pass before commit. Enable the hook once per clone: `git config core.hooksPath .githooks`.

## Agent skills

### Issue tracker

Issues and specs live under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. Glossary at `GLOSSARY.md`, ADRs in `docs/adr/`. See `docs/agents/domain.md`.




