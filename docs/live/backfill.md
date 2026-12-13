# Calibration backfill

A one-off, manual job that walks twelve months of Form 4 history for the resolved universe, the same
twelve months of House Clerk PTR history and the same twelve months of FINRA short-interest cycles,
and stores the parsed rows as calibration evidence. It exists so strength, half-lives and role priors
can be inspected against a year of real filings **before go-live**. It creates no ledger pick and no
cohort: the forward record must start empty.

The window is the twelve months before the run, not the nightly seven-day floor. Each source keeps
its own progress table, so the nightly cursor is untouched and a completed name or page is not
refetched unless `--restart` is given. The House walk is the annual index of every year the window
touches, one paced index request per year, then candidate pages within the year; a resumed run starts
at the unfinished page. The FINRA walk is every published cycle inside the window, oldest first, one
cycle per progress row: the immediate predecessor is fetched as a prior seed if it is absent, and a
resumed run starts at the unfinished cycle.

## Run

Live desk only; the command refuses the demo database.

```
$env:FAROUT_MODE="live"
pnpm backfill:dry      # walk the history years/pages and count what would be fetched; stores nothing
pnpm backfill          # fetch, parse and store calibration rows, then price the dates
pnpm backfill:report   # read the role evidence and biases; no network
```

`--limit N` narrows the run to the first N universe names (and the first N House subjects);
`--months N` changes the window. A run that is interrupted resumes at the unfinished page on the
next invocation. `--restart` clears progress and walks completed work again; stored rows are
idempotent, so this does not duplicate.

Politeness is the normal transport: one request per second, a declared contact User-Agent and
exponential backoff. Price history is requested in explicit chunks under Yahoo's one-year chart
range and each covered chunk is remembered, so a resume does not spend the rate again. A House
document is priced from its own parsed tickers and trade dates, ten days before and forty after,
before the store transaction.

## What is stored

- Every parsed row is marked `calibration = 1` and linked to the backfill run. `observed_at` is the
  filing date and `informed_at` is the transaction date.
- A missing reported price falls back to that day's cached close with `price_fallback` set, exactly
  as the nightly ingest does.
- A missing historical bar is not filled from an older close. It is recorded in
  `price_unpriced_days` and listed in the run report as an explicit unpriced expectation.
- A House scan is typed `needs_ocr`, a malformed PDF is typed `rejected`, and a filer the official
  list cannot resolve still stores on an unresolved actor with a queue row. None of the three
  aborts the page; all are counted in the run report.
- A FINRA row is a signal only inside the universe and only against the immediately preceding
  cycle's raw bytes. A prior whose raw file retention pruned is fetched again before the
  comparison; if it still cannot be read, the cycle is skipped with the reason and keeps its
  progress for the next run. A bare cycle is a superseded print every fourteen to seventeen days,
  so it is compared with, never treated as a standing level. Only a row that clears the cheap
  change and cover floors is priced, and its publication window is requested ten days before and
  forty after the print, capped at the run instant.
- A 403/404 on a re-offered accession is a tolerated post-acceptance deletion: the row leaves the
  index and stays in history.
- No cohort, pick, position or outcome row is written. The backfill leaves the ledger empty, but
  the next nightly ledger day will open cohorts for every current backfilled signal (the ledger's
  designed settlement of a past entry). Run the backfill before go-live so that settlement is
  deliberate; the picks a later nightly makes are still next-close, never retroactive.

## The nightly pass does not re-price calibration rows

The nightly ledger stage re-prices a forward signal from cached history, but it skips
`calibration = 1` rows. A calibration row the backfill called unpriced stays unpriced and keeps its
`price_unpriced_days` expectation until a later backfill retry prices it; the nightly pass cannot
quietly change the evidence a completed calibration run reported. A `price_unpriced_days` key shared
with a forward row is cleared only when no unpriced signal on that ticker/day remains.

## Biases to hold while reading the calibration

These are reproduced in the generated operator notes (`data/backfill/notes.md`) and in
`GET /api/v1/calibration` `operator_notes`.

- **Survivorship.** The universe is today's resolved snapshot plus watchlist. Names that left
  before it was resolved are absent. Delisted names still in `universe` are included, unlike the
  nightly job, but their price series stop, so late-window returns are measured on short or missing
  history.
- **Amendment bias.** EDGAR serves the current document set. A 4/A supersedes its original, so a
  restated row counts once and a withdrawn row counts zero. A correction accepted after the run is
  only seen if that accession is fetched again; the nightly re-offers recent accessions, older
  history does not. House PTRs carry no original Filing ID, so an amendment is matched on filer,
  asset, trade date and direction: a wholly rewritten row can miss and store beside its original.
- **Schema drift.** Filings before the 2023 schema carry no `aff10b5One`, so historical plan exits
  are undercounted and old sales read slightly stronger than they were.
- **House identity and scans.** A historical PTR whose printed filer no longer matches the current
  member list stores on an unresolved actor and stays out of AIX until promoted; a historical scan
  is `needs_ocr` and contributes no rows. Both are counted gaps, never silent drops.
- **Price provider.** Yahoo serves at most one year per chart request and is unofficial. Bars older
  than the cache are only as complete as the provider's history; a missing bar is pending, never
  filled.
- **Short-interest mapping and revision.** FINRA flattens class shares (`BRK.B` becomes `BRKB`), so a
  row maps to the universe only by its flattened ticker; an unmapped symbol contributes no signal.
  Positions are left as reported and the split and revision flags are carried, so a later restatement
  or split is visible rather than silently divided. The first cycle in the window needs its
  predecessor as a seed, and FINRA's own publication lag means the newest print is already seven
  business days old.

## Reading the report

`pnpm backfill:report` and `GET /api/v1/calibration` show, per role, the ADR-0007 prior, the count
`n`, the hit count, the empirical rate, the shrunk posterior and whether the evidence is usable at
`n ≥ 5`. A hit is a backfilled `P`/`S` row whose direction-signed issuer return over 20 trading
days, entered at the next close and split-adjusted, is positive. A row without an entry or exit bar
stays pending and is excluded.

Calibration is evidence for tuning priors and half-lives, not a backtest engine: there is no
transaction cost, benchmark or position sizing here. The forward paper ledger measures those.
