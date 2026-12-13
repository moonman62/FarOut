# Data contract and adapters

The shipped fixtures obey the same contract a live adapter must. Fields marked *required* are validated by `scripts/validate-signal.js` and the seeder.

## Signal record

```json
{
  "external_id": "insider:0001234567-26-000042",
  "issuer_ticker": "NVDA",
  "lens": "insiders",
  "kind": "open_market_buy",
  "direction": "bullish",
  "title": "Director open-market purchase, 12,400 sh @ $171.20",
  "detail": "Two-day buy after a 9% drawdown; first director purchase in 14 months.",
  "strength": 4,
  "informed_at": "2026-11-18",
  "observed_at": "2026-11-20",
  "source_kind": "sec_form4",
  "source_ref": "Form 4 — accession 0001234567-26-000042",
  "source_url": "https://www.sec.gov/Archives/edgar/data/1045810/000123456726000042/0001234567-26-000042-index.htm",
  "excerpt": "…acquired 12,400 shares at $171.20…",
  "provenance_quality": 1.0,
  "crowding": 0.18,
  "actor": { "external_id": "actor:j-marchetti", "name": "Julia Marchetti", "kind": "insider", "alpha": 0.71 }
}
```

Required: `external_id`, `issuer_ticker`, `lens`, `kind`, `direction`, `strength` 1–5, `informed_at`, `observed_at`, `source_kind`, `source_ref`, `source_url`, `provenance_quality` 0–1, `crowding` 0–1. `observed_at ≥ informed_at`. Allowed kinds are enumerated in `src/config.js`; unknown kinds are rejected so scores cannot silently drift.

## Lenses and kinds

- `insiders`: `open_market_buy`, `open_market_sell`, `cluster_buy`, `cluster_sell`, `plan_exit`, `option_exercise_hold`
- `disclosures`: `risk_factor_added`, `risk_factor_removed`, `guidance_tone_shift`, `customer_concentration`, `segment_disclosure_shift`, `mdna_hedge_added`
- `positioning`: `short_interest_surge`, `short_interest_drop`, `options_skew_bearish`, `options_skew_bullish`, `unusual_call_volume`, `unusual_put_volume`

## Source classes and quality

| `source_kind` | Typical quality | Notes |
|---|---|---|
| `sec_form4`, `sec_13f`, `sec_8k`, `sec_10q`, `sec_10k` | 0.95–1.00 | primary filings, permalink required |
| `house_stock_act`, `senate_stock_act` | 0.90 | filing portal link |
| `finra_short_interest` | 0.85 | semi-monthly settlement date |
| `exchange_options_summary` | 0.80 | daily aggregate |
| `occ_options` | 0.70 | keyless clearing-house print, no actor |
| `aggregator` | 0.60 | must link the primary source too |
| `social` | 0.40 | actor alpha must carry the weight |

## Adapter interface

The normative source contract is `docs/SOURCES.md`: descriptor fields, `discover`/`fetch`/`parse`/`store`, typed rejections, the store's `alert_days` result and the House access policy. The older one-line adapter shape below still describes the signal fields a parser must produce.

```js
export const id = "sec-form4";
export const lens = "insiders";
export async function fetchSince(cursor) → { records, nextCursor }
export function toSignal(record) → signal | null   // null = rejected, logs reason
```

Rules:

1. Idempotent on `external_id`; re-runs upsert, never duplicate.
2. Never invent timestamps. Missing `observed_at` = reject.
3. Map only facts; text fields are quotes or neutral summaries, never advice.
4. Set `crowding` in the adapter from coverage/ownership inputs; default 0.5 when unknown and say so in `detail`.
5. Respect provider rate limits; persist `cursor` in `settings`.
6. Dry-run mode prints mapped records without writing.

## Live Form 4 parsing

`src/form4.js` turns raw Form 4 XML into signal rows, or a typed rejection. It reads only the non-derivative table and only transaction codes `P` and `S`; a row in the derivative table (an option exercise) never becomes its own signal. Each accepted row is keyed `(accession, table, row_index)` — `table` is always `non_derivative` — so a filing with several rows yields several signals and an amendment can target one row.

Every reporting owner is kept: the first owner becomes the lead actor (`actor_id` = `owner:<cik>`), the rest are serialized into `co_owner_json` and stored as actors too. A document-level `aff10b5One` flag maps a sale to `plan_exit` and is recorded on every row; `transactionTimeliness` `L` sets `timeliness` and adds "Filed late." to the detail without dropping the row. `observed_at` is the acceptance timestamp and `informed_at` the transaction date.

Rejection codes are stable and land on the inbox row: `missing_accession`, `absent_xml`, `malformed_xml`, `not_form4`, `missing_issuer`, `missing_symbol`, `missing_owners`, `too_many_owners`, `missing_non_derivative_table`, `misordered_document`, `malformed_row`, `unknown_code`, `no_supported_rows`. An unknown code beside an accepted row is a warning, not a rejection.

The parser also applies the v5.4 structural checks the spec names: a single `ownershipDocument` root, `documentType` `4`/`4/A`, an issuer CIK, 1–10 reporting owners, one `nonDerivativeTable` after the issuer/owners, the required transaction-row fields and the code picklist. This is a hand-rolled sequence validator, **not** a general XSD engine: it does not validate types, facets or namespace prefixes, and unknown elements are ignored so later schema additions remain parseable. Use the official XSD when a stricter check is needed.

| Shape | Recorded fixture |
|---|---|
| Open-market purchase | `test/fixtures/form4/purchase-eltk.xml` |
| Open-market sale | `test/fixtures/form4/sale-cvco.xml` |
| Joint filing (10 owners) | `test/fixtures/form4/joint-amal.xml` |
| Plan-flagged sale | `test/fixtures/form4/plan-sale-908devices-0001836988-26-000033.xml` |
| Late filing | `test/fixtures/form4/late-note-0001193125-25-220851.xml` |
| Amendment | `test/fixtures/form4/amendment-gmrs-0001104659-26-134843.xml` |
| Amendment original (hand-written) | `test/fixtures/form4/gmrs-original.xml` |
| Withdrawing amendment plus original (hand-written) | `test/fixtures/form4/withdrawal-original.xml`, `withdrawal-amendment.xml` |
| Exercise plus sale | `test/fixtures/form4/exercise-sale-htfl.xml` |
| Malformed / absent / unknown | `malformed.xml`, `unknown-code.xml`, `mixed-unknown.xml`, `no-supported-rows.xml`, `holding-only.xml`, `pre-2023-no-flags.xml` |

## Ingest universe

Live ingest is bounded by `data/universe.txt`: a committed, quarterly-refreshed S&P 500 plus Nasdaq-100 membership snapshot with provenance in its header. Each line is `TICKER|broad GICS sector`; the sector is resolved onto the universe row, copied onto a discovered issuer stub and mapped to the ledger's sector ETF, so a live filing still gets its secondary benchmark. Tickers are data; CIK is identity after `pnpm universe` resolves them through the official `company_tickers_exchange.json`. The watchlist is folded in even outside the committed file, without a sector of its own. A name that leaves the exchange file is marked `delisted_at` and kept; `activeUniverse`/`universeForPricing` are the only row sets a discovery or price pass should use, so a delisted symbol never carries a stale close forward. `pnpm universe:dry` validates and reports unmatched names without writing.

## Filing discovery

`pnpm ingest` is one polite pass over the resolved active universe plus the watchlist. `pnpm ingest:dry` runs the same window, prints every filing it would fetch, and writes nothing except the dry-run record; it fetches no XML and skips prices and the ledger. A scheduled run exits before any transport call on a weekend or New York exchange holiday and records a `skipped` run with the reason.

Discovery is installed as a windowless Windows task at 23:30 New York (`pnpm schedule`; definition via `pnpm schedule:show`). Its rotating log is `data/logs/ingest.log`. The wrapper waits for the correct ET moment from any machine time zone; the runbook is `docs/RUNBOOK.md`.

The transport is `src/sec.js`. It declares `User-Agent: FarOut/0.2 (personal desk; <contact>)` on every request, paces one request per second, and backs off exponentially on 403/429 and 5xx. The contact is one local file, `data/contact.txt`, written by `pnpm contact --email=...`; an unset or unusable contact refuses the run before any network call. Discovery is the documented `data.sec.gov/submissions/CIK##########.json`, filtered to forms `4` and `4/A` with an `acceptanceDateTime` strictly past the issuer's cursor. With no cursor the window is the last seven days, so downtime heals without turning a manual run into a backfill. One request per issuer per run; the accession directory is fetched only for a filing that is actually new.

A persistent 403/429 ends the discovery pass as a `failed`, `throttled` run and arms a 15-minute cooldown that later scheduled runs obey without a network call. `pnpm ingest:resume` clears the cooldown and resumes from the cursors; `GET /api/v1/ingest/status` reports `throttled`, `throttle_until` and `resume_command`. A throttle never runs the price or ledger stages early, but those stages still complete for the night so a throttle cannot cost the day's snapshot.

Every fetched document is stored in `filings_inbox` exactly once per **source and accession** (a source without a CIK keeps a null `cik` and its own cursor `subject`) and its signal rows are keyed by `(accession, table, row_index)`, so a rerun never duplicates. The cursor advances only after the filing is stored or rejected. A transport failure stops that issuer and leaves its cursor alone. Raw documents are written under `data/raw/<source>-<accession>.<ext>` (retained 90 days per ADR-0005) and its path is recorded on the signal and inbox row. A document still cited by an open pick or cohort is never pruned; a pruned row keeps `raw_path`, gains `raw_pruned_at`, and its SEC `source_url` still resolves. A rejected row is retried with `pnpm filings:retry <accession>`, which re-opens it and rewinds the cursor named by its own row, inside the seven-day window.

House PTR discovery is one GET of the current year's `financial-pdfs/{YYYY}FD.zip` index per run (the XML entry inside it), filtered to `P` originals whose DocID is past the source cursor. A row whose filer does not match the official member list exactly is kept as a candidate and queued, never dropped. The cursor is per filing year and DocID class (`house-ptr`, subject `2026-2`): DocIDs are monotonic only within a class, so a scan class can never hide an electronic filing. An empty, truncated or malformed index, a missing XML entry or a bad archive fails the discovery stage and advances no cursor; only the index request is made on a dry run, which lists candidates and fetches no PDF. The member list and its committee assignments live in `members`, `committees` and `member_committees`, and are refreshed at most once a day or on demand with `pnpm members:refresh`.

FINRA short interest is discovered from the official Rule 4560 calendar, not by daily polling: settlement is the 15th and last business day of the month and publication is the seventh business day after settlement. The cursor subject is the constant `publication` and its value is the last settlement taken, so a cycle is fetched at most once and a missed publication catches up in order. Fetch is the keyless async bulk POST; a 202 is followed through its status link to a signed S3 result, whose raw bytes are hashed and retained. A 204 (not published yet) and an empty or malformed result both fail the source and advance no cursor. `pnpm finra:probe` is the read-only live check: it opens no database and writes no raw file, and the only server-side effect is FINRA's own async job (usage in `docs/SOURCES.md`). The synthetic `test/fixtures/finra/` set is the offline proof of the same branches, driven by `test/positioning-fixtures.test.js` through intake, signals, the gate and the ledger; the per-case expectations live in `test/fixtures/finra/README.md`.

Signals are a threshold read of the cycle, never the raw row set. The parser accepts the live JSON array (a CSV body is the fallback) and maps `symbolCode` through the active universe exact ticker first, then the exchange-file alias table (every ticker the SEC file names for a CIK, canonical and flattened), then the flattened form, so `BRKA` is the `BRK.B` issuer and `BRKC` is never a prefix match. The alias table is replaced whole at each universe refresh and is empty until one runs; a symbol with no universe resolution emits nothing. A print is compared with the prior retained cycle by re-reading that cycle's raw bytes; the prior position is the denominator. Surge and drop fire only at a 20% change against it, at least 0.5% of the issuer's float and days-to-cover 2, and the ratio is the absolute change over the 20% threshold. `999.99` days-to-cover and zero ADV are explicit no-cover states and are carried, never clamped. Quiet names and non-universe rows emit nothing; the signal key is `(settlement, symbol)`, so a cycle rerun upserts. `informed_at` is the settlement, `observed_at` is the publication day and scoring ages the print on publication. The float denominator is the SEC cover-page share count (`dei:EntityCommonStockSharesOutstanding`), a documented proxy cached on `issuers.float_fetched_at` and refreshed by `pnpm floats` after 30 days. An unknown float (no issuer row, `float_shares` 0, or no successful proxy fetch) cannot trip the float gate, so the signal passes and names the missing float; a known one is named as the proxy. The change and days-to-cover floors always apply.

Positioning surfaces keep the two dates distinct: `publication_date` is the day the print became public and `settlement_date` is the FINRA settlement session (the OCC report session). `ratio`, `days_to_cover` and `days_to_cover_state` ride beside them on every payload and in the dossier brief. `days_to_cover_state` is `reported`, `sentinel` for the 999.99 no-ADV print, `no_adv` for a zero average volume, or `unavailable` for OCC, which has no cover column; the state is stored on the row so zero ADV survives beside its zero days. One UI formatter renders the cover and ratio for both the brief and the wire. `attribution` mirrors `source_ref` so a wire row and a brief cite the same line. `since` on `/api/v1/signals` filters the publication day, never the observation instant. A structural row is priced from its publication-day close, never the session close. The wire and dossier show publication and session as separate fields; the ratio is a compact figure, not a repeated sentence. FINRA and OCC keep separate source-health lines.

## House member identity

`src/identity.js` resolves a printed PTR filer only on an exact official match: normalized last name, first name token, and the `state_district` key (a Senate row would match state and chamber). There is no fuzzy fallback. A clean match updates the member actor as `bioguide:<id>` with role `Representative` or `Senator`, the chamber, state, district and committee codes.

An unmatched, ambiguous or filer-less report gets one stable `unresolved:` actor and one `identity_queue` row per source document, with the reason (`unmatched`, `ambiguous`, `missing_filer`), the printed filer fields and — for an ambiguity — every official candidate. Its rows are stored and visible but an unresolved actor is held out of AIX. `pnpm resolve --actor=<id> --bioguide=<id>` (or the inbox queue surface, `POST /api/v1/actors/:id/resolve`) promotes the actor, moves every stored signal onto `bioguide:<id>`, closes the queue rows and deletes the placeholder. Discovery strings are only evidence: the store re-resolves the PDF's printed filer against the stored list on every write and retry.

A post-acceptance deletion (a 403/404 on an accession discovery offered again, for example after a backfill or a rewound cursor) is tolerated: the inbox row becomes `deleted` with a `deleted_at`, the accession's rows leave the index but stay in history, and the run still finishes `ok`. A first fetch that 403/404s is recorded the same way instead of as a rejection.

A `4/A` supersedes the filing it restates. Candidates must agree on issuer, period, owner CIK set and `dateOfOriginalSubmission` and share at least one row; every candidate in the chain is retained, marked `superseded` with a `superseded_by` accession, and the amendment points back through `amendment_of`. Rows the amendment does not repeat are withdrawn. Scoring and ledger builds read only rows with `superseded_by` and `withdrawn_at` both null, so an original plus its amendment never sum into extra conviction. A same-owner, same-period `4/A` without a matching row does not supersede, and a brief states how many amended or withdrawn rows are excluded from the index.

House access is personal, non-commercial under 5 U.S.C. app. § 105(c), with the declared contact User-Agent and one index request per run; the boundary and the pacing rule are recorded in `docs/SOURCES.md`.

## OCC options observations

`occ-options` pulls the prior completed session for every active universe symbol after the close:
call volume, put volume and the per-series call/put open interest, three paced requests behind a raw
JSON cache keyed by symbol and report day. Volume is summed across account types and exchanges and
kept beside the per-account breakdown; the series list is kept in full so the moneyness read has
its contracts. Spot is the report session's cached close.

Classification is against the symbol's own 20-session median: a side needs four times that median,
rising open interest and 500 contracts, and calls read bullish while puts read bearish. Fewer than
twenty prior sessions is a cold start and emits nothing; there is no median to multiply. The skew
signal is the put/call open-interest ratio inside ten percent of spot, with series inside two days
of expiry excluded, and needs at least two contracts and twenty open contracts on each side. A
missing spot or thinner coverage leaves the day volume-only and writes the reason on the inbox and
on every signal. `observed_at` is the publication instant, `informed_at` is the report session, and a
missing publication date is a store refusal (the schema's empty default only serves older rows).
Every row copies the descriptor's model, edges and dates, and the key is the accession and side, so
a rerun updates the row rather than duplicating it.

`occ_observations` is unique on `(symbol, report_date)` and carries `publication_date`, the volume
and open-interest totals, `series_json`, `spot`/`spot_source`, the raw path and hash, the source id
and the calibration flag. A rerun of the same symbol and day updates that row rather than
duplicating it. A `404`, a malformed body and a symbol with no volume or series are typed inbox
rejections; a symbol with volume but thin series coverage is stored and leaves `spot` null when no
bar exists. Options are forward-only and take no part in the calibration backfill. The synthetic
`test/fixtures/occ/` set covers a quiet day, both volume thresholds, thin open-interest coverage and
an ETF against a shared 20-session baseline; `pnpm occ:probe [SYMBOL]` is the read-only live check
and passes `cacheDir: null`, so it never warms the nightly cache.

`GET /api/v1/ingest/status` exposes the last run, the last success, per-source health (`sources[]`), live signal count, run counts, the current errors and the throttle cooldown with its `resume_command`. A source is its own health line, so a House failure is distinguishable from an EDGAR one and a House outage degrades only the House stage. A `running` row older than an hour is reported as stale rather than blocking a new run. `ingest_runs` rows are append-only. The desk rail shows the same last-run health with a link to the inbox.

## Watchlist alerts

Alerts are generated by ingest, never by a page view. `src/alerts.js` is called inside the filing's store transaction, after supersession and derived strength have landed, and counts only stored current rows: `source = 'live'`, the ticker is on the watchlist, `strength >= ALERT_MIN_STRENGTH` (4, derived, so clusters and unpriced high-strength rows qualify), and `superseded_by`/`withdrawn_at` are null.

The alert is append-only with a partial unique index on `(ticker, day)`, where `day` is the **New York** day the run belongs to (an acceptance crossing midnight keeps the prior ET day, not its UTC date). A rerun therefore updates the one row; a later qualifying signal the same day updates its `count` and body from the stored rows and reopens it only when it adds a new signal. A `4/A` sets `amends_accession` and the superseded original never counts beside it. A tolerated deletion adds no alert but recounts the standing day down to zero. Each alert carries a primary-filing `source_url` and the `#/issuer/<ticker>` dossier link, and `read_at` powers the unread bell count.

## Calibration backfill

`pnpm backfill` is a manual, live-only job that walks twelve months of history for the resolved
universe and stores the parsed rows with `calibration = 1`: EDGAR submissions for Form 4, the annual
House Clerk disclosure indexes for PTRs and FINRA's published short-interest cycles, through the same
intake seam and optional `price` hook as the nightly. It is evidence for priors and half-lives, not a
ledger: no cohort or pick row is written. `pnpm backfill:dry` counts the filings and pages it would
fetch and stores nothing; `pnpm backfill:report` prints the role evidence without network.
`--restart` clears progress, `--limit` and `--months` narrow the run.

FINRA is walked oldest cycle first, one cycle per progress row, so every signal compares against the
immediately preceding official print. The predecessor of the oldest cycle is fetched as a prior seed
even when it falls outside the window. A prior whose raw bytes retention pruned is fetched again
before the comparison; if it still cannot be read, its dependent cycle is skipped with a reason and
keeps its progress for the next run. Options are forward-only, so the FINRA walk carries no OCC
history.

The job uses `filings.files[]` pages (`submissionsPage`) for EDGAR, `{year}-{class}` House pages and
one settlement per FINRA cycle, keeps per-issuer, per-page and per-cycle progress in
`backfill_progress`, and leaves `ingest_cursors` alone so the nightly seven-day window does not grow.
A completed issuer, page or cycle is skipped on a rerun. A
403/404 on a re-offered accession is the same tolerated deletion as the nightly path. `observed_at` is
the filing (or acceptance) timestamp and `informed_at` the transaction date; a missing historical bar
is recorded in `price_unpriced_days` and reported as an explicit unpriced expectation instead of being
filled from an older close. `priceSignalsFromCache` skips calibration rows, so the nightly pass never
re-prices the completed evidence; only a later backfill retry does, and a shared ticker/day
expectation clears only when no unpriced signal remains.

Pre-2023 documents carry no `aff10b5One` and parse as purchases with `plan_flag = 0`. Delisted
universe names are walked too, which reduces survivorship bias but not to zero: names that left
before the universe was resolved cannot appear, and their price series stop. Amendments mean only
the current document set is counted; corrections after the run are only seen if the accession is
fetched again. House PTRs carry no original Filing ID, so an amendment matches on filer, asset, trade
date and direction and a wholly rewritten row can miss. A historical filer the official list cannot
resolve stores on an unresolved actor and stays out of AIX; a scan is `needs_ocr` and contributes no
rows. Every bias, including these House gaps, is written to `data/backfill/notes.md` per run and
repeated in `GET /api/v1/calibration` `operator_notes`.

## Price bars and unpriced days

`src/prices.js` fetches one Yahoo `v8/chart` file per active universe ticker per day, with a browser User-Agent and a 1 request/second pace. A file is cached to `price_bars` with raw `open/high/low/close`, `adjclose`, split and dividend events and a `retrieved_at` stamp. A second fetch for the same ticker and day is a cache hit, including a negative one. A 404, throttling or absent bar lands in `price_unpriced_days` with a reason and is counted in `GET /api/v1/meta` `prices`; it is never filled with the previous close. Delisted universe names are skipped but keep their bars.

Ledger values use the raw `close` with a split-adjusted share count (`splitAdjustedShares`/`marketValue`); returns use raw closes with the same split factor (`returnBetween`). `adjclose` is stored for reference and never mixed into a raw figure.

Yahoo cannot serve a chart `range` older than a year, so the backfill asks with explicit
`period1`/`period2` chunks of at most 90 days (`ensurePriceHistory`). A covered window is recorded
in `price_history_ranges` and reused; a failed chunk is not recorded and is retried.

Signals carry `shares`, `price_usd`, `value_usd` and `price_fallback`. The fallback is set when the filing omits `transactionPricePerShare`; the store then uses that day's cached raw close if one exists, otherwise the value stays null for scoring to exclude.

On a scored signal, `components.priced` is the price gate alone and `components.in_index` is every gate together. A priced non-fit congressional row is therefore not unpriced: it counts in the issuer's `non_fit_count`, while `unpriced_count` covers only rows with no usable price.

## Congressional evidence

House rows keep `relationship`, `amount_low`, `amount_high`, `committee_fit`, `notification_date` and the source descriptor's scoring fields. Fit is a snapshot when stored and a join when scored: surfaces read the score's `committee_fit`, never the stored column, so a committee change lands without a re-ingest. A trade and its beyond-45-day `late_disclosure` sibling share the `accession`; the late row is its own signal and the pair groups by that accession.

## Paper ledger

The ledger is the pre-registered scoreboard from ADR-0006 and runs inside the nightly job, after discovery and after prices. Its rules constant is `LEDGER_RULES_VERSION` (`ledger-1`); changing any rule bumps it and restarts the count. `runLedgerDay` is the one build call and runs in a transaction.

Daily order is fixed: append corrections, fill entries and close horizons on the day's close, materialise the AIX snapshot, then create the day's books and open the signal cohorts with entries scheduled for the *next* trading-day close. A later run on the same day fills and closes but never re-scores the day, so a snapshot is fixed once written (`ledger_days` records the materialisation). A pick or cohort is never filled on its own snapshot or disclosure day.

- `daily_ranks` is the day's AIX snapshot: every issuer with current live signals, its components and rank. Only names whose `components.priced` is true are book-eligible, whatever `priced_since` says.
- `paper_books`/`paper_positions`: two unlevered $100k books, top ten bullish for long and top ten bearish for short at AIX ≥ 58, equal weight, no compounding. Each pick opens a 5- and a 20-day position.
- `cohorts`: every current live signal opens a direction-signed 5- and 20-day cohort at the same next close and the same 15 bps round-trip cost. `accession` is copied onto the cohort; `aix` is the issuer's stored snapshot value at open.
- Benchmarks: `SPY` primary and the issuer's sector ETF secondary, both fetched explicitly by the price stage via `priceLedgerDay`. An unmapped sector still gets the SPY leg and records a null sector leg. Excess is the costed, direction-signed issuer return minus the benchmark return; `hit` is strictly positive excess.
- Unpriced: a missing entry close waits for a settled day and then marks the row `unpriced` with a reason and no fill. A missing exit close does the same. Unpriced rows never enter metrics and never receive an outcome.
- Horizons are exact trading sessions (`addTradingDays`); a result (`outcomes`) exists only after the exit close is in the cache.
- Append-only: fills and exits are written once. When a 4/A supersedes or a deletion withdraws the source row, the ledger appends a `ledger_events` row (`cohort_superseded`, `cohort_withdrawn`, and the position equivalents) and records the marker; the recorded fill is untouched. Metrics count superseded cohorts and report the count.
- `ledgerMetrics` is the engine read: mean/median excess, hit rate, information coefficient of AIX against forward excess with its pair count, and paper max drawdown per book from a marked equity curve.

`ledgerSummary`/`ledgerBooks`/`ledgerCohorts` (`src/ledger-read.js`) are the read model behind `/api/v1/ledger*` and the Ledger page. `LEDGER_SUCCESS` holds ADR-0006's five read thresholds verbatim, the thin-sample floors and the 120-day kill clock; a thin label never hides a value. Lists keep `open`, `closed`, `unpriced` and `superseded` state explicit, and unpriced rows stay out of metrics. `ingestStatus` reports `health` and `last_bad_night`; a `partial` run, which is how a ledger-stage failure surfaces, is never counted as the last success.

Correctness rules: build only from current (`superseded_by` and `withdrawn_at` null) live rows; issuer returns use `returnBetween` and values use `marketValue`, so splits cannot corrupt a result; benchmark symbols and held delisted tickers join the active universe in the price pass.

## Fixture generation

`scripts/seed.js` uses mulberry32 with seed `0xFAR0UT` (numeric `20261210`). Given the same seed and date anchor it produces the same universe and signals. Price series are random walks anchored to the fixture price with per-issuer volatility. Nothing in the fixtures claims real events; the UI banner and `meta.demo` say so.

## Verifying fixtures

`pnpm test` asserts: known issuer references, `observed_at ≥ informed_at`, kind/lens pairing, bounded strength/quality/crowding, at least one signal per lens, and at least three corroborated clusters.
