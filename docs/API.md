# API v1

Base URL: `http://127.0.0.1:8787`. All `/api/v1/*` calls need `X-API-Key` (or `?key=`). The key lives in `data/api-key.txt` and is shown on the app's API page. Errors: `{ "error": { "code": "...", "message": "..." } }`. Every successful payload includes `source` (`live`|`demo`), `as_of` (ISO timestamp or `null` before the first live ingest) and `demo`; every score payload also includes `methodology_version`. Unset `FAROUT_MODE` serves the live `data/live.db`; `FAROUT_MODE=demo` serves the seeded fixture desk.

Rate limit: 120 requests/minute per key, `429` with `Retry-After`.

## Discovery

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/bootstrap` | loopback-only: `{ api_key, demo, methodology_version }` |
| GET | `/api/v1/meta` | universe, lens catalogue, kind weights, half-lives, disclaimers; `universe` carries `{ total, active, delisted, last_refresh_at }` |
| GET | `/openapi.json` | machine-readable schema |
| GET | `/llms.txt` | agent-oriented summary |

## Reads

| Method | Path | Parameters |
|---|---|---|
| GET | `/api/v1/opportunities` | `lens`, `tier`, `direction`, `sector`, `q`, `min_aix`, `limit` (≤100), `offset`, `sort=aix\|freshness\|lag` |
| GET | `/api/v1/issuers` | `q`, `sector`, `limit`, `offset` |
| GET | `/api/v1/issuers/:ticker` | full dossier incl. components, signals, counters, notes |
| GET | `/api/v1/issuers/:ticker/brief` | agent brief |
| GET | `/api/v1/signals` | `lens`, `kind`, `direction`, `ticker`, `since` (publication day, falling back to observation), `min_strength`, `limit`, `offset` |
| GET | `/api/v1/filings` | `state=fetched\|parsed\|needs_ocr\|rejected\|superseded\|deleted`, `ticker`, `limit`, `offset`; response carries `queue_count` |
| GET | `/api/v1/filings/queue` | `state=open\|resolved`, `limit`, `offset`; unresolved filers with reason, printed filer and official candidates |
| GET | `/api/v1/actors` | `kind`, `status=resolved\|unresolved`, `sort=alpha\|signals`, `limit`, `offset` |
| GET | `/api/v1/actors/:id` | profile + committees + recent signals |
| GET | `/api/v1/members` | `q` name search, `limit`; the identity picker |
| GET | `/api/v1/alerts` | `unread_only`, `limit`; each item carries `day`, `count`, `run_id`, `source_url`, `dossier_url` |
| GET | `/api/v1/watchlist` | tracked issuers with current AIX |
| GET | `/api/v1/ingest/status` | last run, last success, last bad night, health, per-source health, filing/signal/run counts, current errors, throttle cooldown and its `resume_command` |
| GET | `/api/v1/ledger` | rules version, counts, metrics, five 60-day thresholds, kill clock, corrections |
| GET | `/api/v1/ledger/books` | `side=long\|short`, `state=all\|open\|closed\|unpriced\|superseded`, `limit` |
| GET | `/api/v1/ledger/cohorts` | `horizon=5\|20`, `state`, `limit` |
| GET | `/api/v1/calibration` | pre-go-live role evidence, last backfill, coverage and operator biases |

## Writes (JSON body; local, no keys beyond the API key)

| Method | Path | Body |
|---|---|---|
| POST | `/api/v1/watchlist` | `{ "ticker": "NVDA", "note": "supply check" }` |
| DELETE | `/api/v1/watchlist/:ticker` | — |
| POST | `/api/v1/notes` | `{ "ticker": "NVDA", "body": "...", "source_url": "https://…", "confidence": 0.7 }` |
| DELETE | `/api/v1/notes/:id` | — |
| POST | `/api/v1/alerts/read` | `{ "ids": [1,2] }` or `{ "all": true }` |
| POST | `/api/v1/actors/:id/resolve` | `{ "bioguide_id": "H001072" }` |
| POST | `/api/v1/filings/queue/:id/resolve` | `{ "bioguide_id": "H001072" }` |
| POST | `/api/v1/members/refresh` | — |

`GET /api/v1/alerts` returns `unread` as the total unread backlog, independent of `limit`, so the bell dot is not page-size dependent. An alert is one per watched issuer per observed day (`day`), a `count` of qualifying live signals, the ingest `run_id` that produced it, a primary-filing `source_url` and a `dossier_url`; `read_at` is null until marked. Live alerts come only from ingest, and calibration backfill rows mint none.

## Opportunities object

```json
{
  "ticker": "VST", "name": "Vistra", "sector": "Utilities",
  "aix": 81, "tier": "critical", "direction": "bullish", "confidence": 0.74,
  "consensus_gap": 62, "signal_count": 5, "lenses": ["insiders", "disclosures"],
  "top_signal": "…", "components": { "conviction": 1.9, "crowding": 0.22, "edge": 0.68, "corroboration_bonus": 0.24, "freshness": 0.83 },
  "reasons": ["…"], "priced_since": 0.031, "methodology_version": "aix-1"
}
```

`methodology_version` follows the database: `aix-4` on the live desk, `aix-1` on demo. Scores are never compared across versions. Live items also carry `unpriced_count` and `non_fit_count`, and `components` reports `derived_strength`, `crowding`, `drift_ratio`, `repeat_filings_30d`, `mean_alpha`, `priced_count`, `unpriced_count`, `non_fit_count` and `unresolved_count`. A congressional signal additionally reports `source_id`, `committee_fit` (derived from the actor's live assignments, never the stored snapshot), `fit_bonus`, `band_midpoint`, `band_low`, `band_high`, `band_cap`, `relationship`, `relationship_discount`, `late`, `late_disclosure`, `due_date` and `timeliness`; `in_index` is false for a non-fit, unresolved or unpriced row, and `components.priced` stays true for a priced non-fit row. The reasons name the gate that held it; only a missing price is called unpriced.

## Signal object

`{ id, external_id, ticker, actor, lens, kind, direction, title, detail, strength, observed_at, informed_at, lag_days, source_kind, source_id, source_ref, source_url, excerpt, provenance_quality, provenance_floor, reliability_discount, eligibility_rule, relationship, committee_fit, amount_low, amount_high, components, reasons, evidence, methodology_version }`. `source_id` and the provenance floor carry the source's trust contract; a House row's `source_url` is the Clerk PDF and its `accession` is the DocID. A trade and its `late_disclosure` sibling share the accession, so a client can group them as one accepted event.

A positioning row adds `publication_date`, `settlement_date`, `ratio`, `days_to_cover`, `days_to_cover_state` and `attribution`. `observed_at` is the publication instant and `informed_at` the settlement or report session; a missing `publication_date` is a store refusal. `settlement_date` is the FINRA settlement or the OCC report session; both are shown apart in the desk and the brief. `ratio` is the threshold multiple (the absolute change over 20% on FINRA, the volume or skew multiple on OCC). `days_to_cover_state` is `reported`, `sentinel` (the 999.99 no-ADV print), `no_adv` (zero average volume) or `unavailable` (OCC never prints the column); `days_to_cover` stays null for OCC. `attribution` mirrors `source_ref`, the citable line such as `SHORT-INTEREST <settlement> <symbol>` or `OCC <report> <side>`. A positioning signal carries no actor.

## Actor object

`GET /api/v1/actors/:id` returns the profile plus `chamber`, `state`, `district`, `committees[]` (`{ comcode, rank, name }`), `relationship_mix` (`{ self, spouse, dependent, joint, total }`), recent `signals[]` (scored as on the wire) and `queue_url`. An unresolved filer carries `status: "unresolved"`, its `queue_reason` and `queue_url: "#/filings"`; its rows stay out of AIX.

## Brief object

`{ ticker, generated_at, direction, aix, tier, confidence, consensus_gap, thesis, facts[], counters[], positioning[], unknowns[], questions_for_agent[], provenance[], components, ingest_run, methodology_version, demo, source, as_of }`.

`facts` are sourced sentences. `positioning` carries the same rows compactly as `{ signal_id, ticker, direction, strength, title, observed_at, informed_at, publication_date, settlement_date, ratio, days_to_cover, days_to_cover_state, attribution, source_ref, source_url }`, so an agent can date and cite a structural print without parsing prose. `provenance[]` repeats those fields. `unknowns` list missing lenses, stale evidence and low-provenance items so agents can hedge. A live brief also names unpriced days, superseded or withdrawn rows, actors below the five-cohort floor and calibration rows on the file. `ingest_run` is `{ run_id, status, started_at, finished_at, partial }` and a `partial` or `failed` run is stated in `unknowns`. A brief only cites rows from its own `source`: rows from the other mode are counted in `unknowns`. Briefs are for reasoning assistance, not advice.

## Retention

Raw XML is pruned automatically after 90 days. Signals, price bars, the filing inbox and the ledger are permanent; a pruned signal keeps its `accession`, `source_url` and `raw_path`, with `raw_pruned_at` dating the prune. A document still cited by an open pick or open cohort is never removed.

## Filings inbox object

`GET /api/v1/filings` returns `{ items[], counts, queue_count, limit, offset, count, source, as_of, demo }`. An item is `{ accession, cik, ticker, form_type, filed_at, fetched_at, state, reject_reason, note, amendment_of, original_submission_date, superseded_by, deleted_at, provenance_url }`.

`GET /api/v1/filings/queue` returns `{ items[], count, open, source, as_of, demo }`. An item is `{ id, source_id, accession, actor_id, reason, filer, candidates, note, state, created_at, resolved_at, resolved_bioguide_id }`; `reason` is `unmatched`, `ambiguous` or `missing_filer` and `candidates` carries `{ bioguide_id, name, state, district, chamber }`. An unresolved actor is visible on its rows but scoring holds it out of AIX until a resolve call moves the rows to `bioguide:<id>` and closes every open queue row for that actor.

`needs_ocr` is retained evidence, not a rejection: the PDF had no text layer, so it is visible and filterable until an OCR pass exists. `superseded` and `deleted` are retained evidence too. `superseded_by` names the amendment that replaced the filing, `amendment_of` names the restated original with `original_submission_date`, and `deleted_at` dates a tolerated post-acceptance deletion. Signals from `superseded` or `deleted` accessions stay in history but are excluded from the index that `/api/v1/signals`, dossiers and scoring read.

## Ingest status object

`{ health, sources[], last_run, last_success, last_bad_night, running, stale_running, counts, errors[], source, as_of, demo }`. `health` is `never|running|stale|ok|partial|failed|skipped|throttled`. `sources` is one entry per registered source: `{ source_id, label, health, last_run, last_success, last_bad_night, polled, fetched, stored, rejects, needs_ocr, error }`, where `health` is `never|ok|failed|skipped`. A House outage is `house-ptr.health: "failed"` while `sec-form4.health` stays `ok`; the overall run is `partial`, not `failed`, whenever another source still discovered. A run is `{ id, started_at, finished_at, status, trigger, dry_run, issuers_polled, filings_fetched, signals_stored, rejects, error, stages }` and `status` is `running|ok|partial|failed|skipped`; `stages` is the run's per-stage `{ stage, status, elapsed_ms, polled, fetched, stored, rejects, needs_ocr, error }` record, including one `source:<id>` stage per source, so a slow or failed source is visible after the fact. A `partial` run means a stage after discovery failed or a source was out while another stayed healthy, so it sets `health: partial`, is the `last_bad_night` and is never the `last_success`; `last_bad_night` persists after a later ok run so a bad night stays visible. `counts` holds `filings` by inbox state, `live_signals` and `runs` by status. `errors[]` carries recent `partial`/`failed` run messages. A tolerated 403/404 is a `deleted` filing, not a run error. `running` is false once a run has been `running` longer than an hour (`stale_running` true, `health: stale`). While a throttle cooldown is armed, `health` is `throttled` and `resume_command` names the way out. A dry run is recorded with `dry_run: true` and zero fetch/store counts because it yields before any store. The contract behind the `source:<id>` stage is in `docs/SOURCES.md`.

## Paper ledger object

`GET /api/v1/ledger` returns `{ rules_version, paper: true, equal_weight: true, available, empty, thin_sample, horizon_days, cost_rate, min_aix, counts, metrics, success_read, kill_clock, corrections[], source, as_of, demo }`.

- `success_read` is ADR-0006 verbatim: `window_days: 60`, `status` `pending|pass|miss`, `met_count`, and five `thresholds` (`cohorts` ≥150, `mean_excess` >0, `hit_rate` ≥0.52, `ic` ≥0.05, `portfolio_excess` >0) each with `target`, `value`, `n`, `thin` and `progress`. The verdict stays `pending` before 60 trading days, however good the progress looks.
- `kill_clock` is `{ limit_days: 120, elapsed_days, days_remaining, reached, started_on, triggered }`; `triggered` is a reached clock without a pass.
- `thin_sample` (30) is the floor under which a metric carries `thin: true`; IC also carries `ic_thin`, drawdown `drawdown_thin`. Thin labels the sample, never hides the number.
- `metrics.cohorts` is keyed by horizon (`5`, `20`) and `metrics.books` by `long`, `short` and `combined`, each with `n` and `mean_excess`; IC also carries `ic_n`, drawdown `days`.
- `counts` holds `days`, `last_day`, `cohorts`/`positions` by state, `corrections` and `unpriced: { total, items[] }` where an item is `{ reason, cohorts, positions }`.
- `available` is false in demo mode; the endpoint still answers 200.

`GET /api/v1/ledger/books` returns books newest first, each `{ id, d, side, rules_version, stale_rules, notional, slot_notional, equal_weight, positions[] }`; a position carries `entry_date`, `entry_close`, `exit_date`, `exit_close`, `horizon_days`, `state`, `label`, `unpriced_reason`, `superseded_at`, `superseded_by`, `excess_return`. `GET /api/v1/ledger/cohorts` returns `cohorts[]` with the same labels plus `observed_at`, `accession` and `aix`. `label` is `superseded` when a correction touched the row, otherwise the engine state. Unpriced rows keep `entry_close`/`exit_close` null and carry the reason; they never enter metrics.

## Calibration object

`GET /api/v1/calibration` returns `{ generated_at, horizon_days, usable_from, backfill, coverage, items[], operator_notes[], source, as_of, demo, methodology_version }`. `items` holds one row per role (`ceo`, `cfo`, `director`, `ten_percent_owner`, `other`) with `prior`, `n`, `hits`, `empirical`, `posterior` and `usable`; `usable` is false below five rows. `backfill` is the last non-dry backfill or `null`, and `coverage` repeats its issuer and signal counts. `operator_notes` records the survivorship, amendment, schema, House identity/scan and provider biases. Calibration rows are marked `calibration: true` on signals and create no cohort or pick; the nightly price pass does not re-price them.

## Agent guidance

1. Start with `/api/v1/opportunities?min_aix=58` for a shortlist; do not fetch the whole universe.
2. For each candidate, fetch `/brief/:ticker` and read `unknowns` before `facts`.
3. Re-fetch before acting; `aix` decays with age and drift.
4. Cite `source_url` and `observed_at` from `provenance[]`.
5. Treat `demo: true` as synthetic events.
6. On the ledger, read `success_read` and `kill_clock` first, and carry `n` beside IC or drawdown; a `thin` sample is context, not a result.
