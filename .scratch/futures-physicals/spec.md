Status: ready-for-agent

# Futures physicals: registered stock and delivery notices

## Purpose

Add a fourth lens, `futures`, whose evidence is physical: how much deliverable metal actually exists
behind a COMEX contract, and who is filing delivery notices against it. The signals say one thing —
paper outruns metal — in four ratio forms. A human reads "registrations down 34% in two weeks" and
"half of today's notices unmatched" without knowing a single chart pattern.

This is the first build whose subject is not an issuer. Everything downstream of a signal (dossier,
alerts, ledger, AIX) keys off `signals.ticker`, so a contract is stored as an `issuers` row with
`subject_class = 'contract'` and three contract columns. No new subject table, no second dossier.

## Non-goals

- No technical analysis: no moving averages, patterns, oscillators or seasonality tables.
- No trading of the contract itself. Futures signals are dossier-only: `eligibility_rule = always`,
  no book slot, no picks. COT and cohort positioning arrive in a later spec.
- No LME, no ICE softs, no energy. US COMEX metals only: `GC`, `SI`, `HG`.
- No price series for contracts. `price_at_disclosure` is the last known settlement for the front
  month when one exists, else `0` with `price_fallback = 0`.
- No bearish kinds. All four kinds are bullish until the inverse has evidence behind it.
- No OCR pipeline. A scanned report stores as `needs_ocr` and waits like every other document.

## Subjects

Contracts are keyed by root, CME month code and two-digit year: `GC Z26` stores as ticker `GCZ26`.
The key is immutable at roll — December stays `GCZ26` when January becomes front. The tracked set is
the front three listed months of each root, refreshed from the exchange's own month listing; an
expired month keeps its history and stops being polled.

`issuers` gains `subject_class` (`issuer` | `contract`, default `issuer`), `contract_root` and
`contract_month` (`Z26`). A contract stub carries `cik = ''`, `sector = 'Futures'`, `industry` the
metal, and zeros in `market_cap`, `float_shares`, `avg_volume`, `price`, `price_5d_ago`.

## Sources

Two modules behind `src/sources/contract.js`, registered in `src/sources/index.js`. Both are
`cadence: daily`, `lag_kind: snapshot`, `provenance_floor: 0.95` (exchange's own records),
`reliability_discount: 0.1`, `strength_model: ratio_tiers`, `lens: futures`.

### `comex-registrar`

The daily warehouse and depository stock report for gold, silver and copper. Parse yields one row per
metal: registered (deliverable) lots and withdrawn lots. The registered series is the supply side.

### `comex-notices`

The daily delivery notice report. Parse yields one row per contract and day: notices filed, notices
stopped. A notice without a stop is an unmatched short.

Both documents are retained as raw bytes in the inbox under their own `source_id`. Neither source
sets an actor; `actorKey()` returns `null` like `finra-short`.

## Kinds and thresholds

| Kind | Direction | Half-life | Expected | Fires when |
|---|---|---|---|---|
| `registered_cover_low` | bullish | 10 | 0.08 | registered cover below 3 days, or registered down 30% over 10 sessions |
| `registered_withdrawal_surge` | bullish | 12 | 0.06 | withdrawals above 20% of registered stock |
| `notice_unstopped` | bullish | 6 | 0.09 | unmatched notices above 50% of the day's notices |
| `notice_queue_build` | bullish | 6 | 0.09 | day-one notices above 2% of paper interest |

Thresholds are named `config.js` constants. Strength uses `ratio_tiers` against the threshold
multiple (`[1, 1.5, 2, 3, 4]` → strength 1–5).

`registered_cover_low` and `registered_withdrawal_surge` are ungated and tagged `anticipatory = 1`;
`notice_unstopped` and `notice_queue_build` fire only from 30 days before first notice day through the delivery month.

Paper interest is the contract's open interest. When the report does not carry it, cover is
`unavailable` — a named state, never zero.

## Dates

`informed_at` is the report's trade date. `observed_at` is its publication instant, exchange-local
converted once at the wire. The publication-date invariant applies unchanged: `observed_at` is at or
after `informed_at`, and neither is derived from `now`.

## Source access

Recon (ticket 08's probe script) established the ground truth, and it is not the obvious one:

- **CME 403s the whole site from this host, per egress IP**, with
  `{"message": "This IP address is blocked due to suspected web scraping activity…"}`. It is not a
  UA problem and no cookie or JS fixes it. Every path — including `robots.txt` — answers 403 here.
- Wayback serves the same artifacts raw through `https://web.archive.org/web/<stamp>id_/<url>`, and
  the archive is fresh enough to be same-day or next-day. So the transport tries CME directly and
  falls back to the newest archived snapshot within `COMEX_SNAPSHOT_MAX_AGE_DAYS`, refusing an older
  one rather than storing a stale row as current.
- Robots allows both hosts: no CME rule covers `/delivery_reports/`, `/clearing/operations-and-deliveries/`
  or `/solutions/clearing/`, and `web.archive.org` has no `Crawl-delay`.
- `.../delivery_reports/MetalsIssuesAndStopsReport.pdf` is one PDF for the exchange day, all metals,
  fixed-width, with a real text layer (3 FlateDecode streams, no images). Sections carry
  `EXCHANGE/ CONTRACT / ISSUED / STOPPED / TOTAL`. The filename carries no date.
- `.../delivery_reports/{Gold,Silver,Copper}_Stocks.xls` are **per-metal binary BIFF** workbooks with a
  `Report Date` / `Activity Date` header and `Registered` per depository. One binary format means one
  new dependency (ADR-0013).
- `https://www.cmegroup.com/markets/metals/precious/gold/calendar` (and the silver and copper
  equivalents) is the first notice day source: an HTML table, 35 months ahead, with a `First Notice`
  column.

## Storage

Two series tables, written before any classification, both rebuildable into signals:

- `registered_stock(ticker, d, registered, withdrawn, PRIMARY KEY(ticker, d))`
- `delivery_notice(ticker, d, notices, stopped, PRIMARY KEY(ticker, d))`

`first_notice_day` lives on the contract stub (`issuers.contract_first_notice_day`), set from the
exchange calendar when the month is registered. A contract's stub is created by the calendar
refresh, not by a notice row, so the delivered months are already known before the window opens.

## Transport

`src/comex.js` owns the two routes and the pacing (one request per second, browser UA, 30s timeout).
Direct CME first; on 403 or a network fault, the Wayback availability API then the raw snapshot.
A 404 from CME is a real absence and does not fall back. The route that answered is recorded on the
inbox note so a run that lived entirely on the archive is visible.

## Outcomes

A report with no deliveries is `parsed` with the note `no notices published` and advances the cursor —
the inbox has no `skipped` state. A scanned report is `needs_ocr`. A malformed report throws and holds
the cursor. A report dated differently from the day fetched throws, so a stale archive page cannot be
stored under today. An unknown metal or contract key is surfaced in the inbox note, never dropped
silently.

## Surfaces

Dossier only, at the existing `/i/<ticker>` route. When `subject_class = 'contract'` the page renders
a contract banner above the signals: root and delivery month, first notice day, registered cover with
its state, and the latest registered/withdrawn pair. Below it a physical series table (last 30
sessions, registered and withdrawn) and the notice tape. Existing signal list, filters and briefs
need no change. The API carries the same facts under a `contract` key on the dossier payload.

## Fixtures

`scripts/seed.js` gains three contracts with a dated squeeze narrative: `SI Z26` draining
registrations into a notice queue with a rising unstopped share, `GC Z26` flat, `HG Z26` with a
withdrawal surge and no notices. Deterministic; dates derive from the fixture epoch.

## Health and recon

`pnpm comex:probe` reads one registrar report and one notice report, prints row counts, cover and
unstopped share, and writes nothing. `pnpm doctor` gains the contract count, the count of contracts
with an unknown cover state, and the age of the newest registered series row per root.

## Acceptance

1. Both sources register, pass descriptor validation and appear in source health.
2. Fixtures seed the three contracts; the demo dossier for `SIZ26` shows the banner, the series and
   two notice signals.
3. `pnpm check` green, including new fixtures-backed parser tests from real captured bytes.
4. A live probe of one registrar report parses registered and withdrawn lots for three metals.
5. An empty notice day stores `skipped`, not a rejection.
6. `pnpm doctor` reports contract health and fails on a non-ISO first notice day.

## Open residuals

- Open interest source unconfirmed; cover stays `unavailable` until it is.
- CME terms of use for redistribution unverified.
- No futures price feed; settlement comes from the last bar if a feed is ever added.
