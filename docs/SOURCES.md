# Source contract

A source is a module behind `src/sources/contract.js`. The job, the intake seam and scoring know the
contract, never a source id. Adding a source is a descriptor, a discovery function, a parser, a store
and one `registerSource` call in `src/sources/index.js` — no job edit and no scorer branch.

The four shipped sources are `sec-form4` (EDGAR Form 4/4-A XML), `house-ptr` (House Clerk periodic
transaction reports, PDF), `finra-short` (FINRA consolidated short interest, async JSON bulk) and
`occ-options` (OCC per-symbol volume and series open interest, JSON). `sec-form4` is the reference
adapter; the House source is the proof that a different format, identity model and cadence need no
job change. The two positioning sources prove the structural seam: `finra-short` carries a
publication calendar of its own and `occ-options` is a no-actor per-symbol snapshot.

## Attribution and personal-use terms

- **FINRA short interest.** Data is FINRA's; attribute it as "U.S. FINRA, Equity Short Interest,
  via `https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest`". FINRA's Website
  Terms allow "your own non-commercial personal or professional use"; the documented API and async
  file route are the intended automation path, so a local personal desk is judgement, not a
  documented safe harbour. No FINRA bulk file is redistributed. Terms:
  <https://www.finra.org/terms-of-use>.
- **OCC options.** Data is OCC's; attribute it as "OCC, Market Data Reports, via
  `https://marketdata.theocc.com/volume-query` and `https://marketdata.theocc.com/series-search`".
  The host is free and keyless, but the formal free/paid and redistribution line was unread behind
  Cloudflare, so the use is personal, non-commercial until confirmed.
- This is a local, single-operator desk. Neither source's raw bytes are published onward; the
  committed fixtures are synthetic, not captured files.
- The read-only probes below are the live sanity check. They keep no copy of the response beyond
  stdout and never write to the desk database or the raw cache.

## Read-only probes

- `pnpm finra:probe` checks one official cycle end to end and prints the SHA-256 of the signed
  result; `pnpm finra:probe --settlement=YYYY-MM-DD --limit=N` pins a cycle and a sample. It opens
  no database and writes no raw file. The only server-side effect is FINRA's own async job.
- `pnpm occ:probe [SYMBOL]` fetches the prior session's three OCC reports, parses them and reports
  volume and open interest. It opens no database, passes `cacheDir: null` so the live OCC cache stays
  cold, and writes no raw document.
- Both probe modules export their check function so `test/probes.test.js` can drive them with a fake
  transport and a committed fixture; a typed rejection or a transport failure is reported and exits
  non-zero, never partially stored.


## Module shape

```js
export const descriptor = { /* fields below */ };
export const document = { kind: "pdf" };   // xml | pdf | text | html | json | binary

export async function discover({ db, transport, members, cursorFor, now, mode }) {
  // → { polled, throttled, subjects: [{ subject, issuer?, groups: [{ candidates }], error? }], extra }
}
export async function fetch(transport, candidate) { /* → { bytes, name?, url? } */ }
export async function parse(bytes, candidate, context) { /* → parsed | typed rejection */ }
export async function price(db, context) { /* optional: prepare trade-date history → { errors, unpriced } */ }
export function store(db, record) { /* → store result */ }
export function documentUrl(candidate) { /* → primary-source URL */ }
export function actorKey(actor) { /* → stable canonical actor key */ }
```

`candidateKey` and `candidateFrom` are optional compatibility helpers.

### discover

One bounded pass, returning a plan:

- `polled` — subjects actually polled this run, for the run counters.
- `throttled` — a source-wide throttle; the caller stops discovery and arms its cooldown.
- `subjects[]` — one cursor subject each: `{ subject, issuer?, groups[], error? }`. `subject` is the
  cursor key, not necessarily a CIK (EDGAR uses the CIK; the House source uses `year-DocID class`).
  `error` records a subject failure without aborting the source unless it is terminal.
- `groups[]` — pages of candidates, `{ pageIndex?, pagesTotal?, candidates[] }`, in the order intake
  should process them.
- `extra[]` — day-level safety nets, `{ stage, candidates[], error? }`.

A discovery failure throws before any cursor moves. Empty, truncated or malformed source metadata is a
throw, never an empty plan. A dry run gets `mode: "nightly"` and the caller fetches no document.

### fetch

Returns the raw bytes plus an optional document name and canonical URL. When the URL is omitted the
intake seam falls back to `documentUrl(candidate)`, which is why that method is required. A `403`/`404`
error with a numeric `status` is a tolerated post-acceptance deletion. Any other throw is that document's error;
the caller keeps its cursor and continues or stops per the typed intake outcome.

### parse

Pure over bytes plus the document-text seam. Returns `{ ok: true, document }` or
`{ ok: false, rejection: { code, message }, needsOcr?: true }`. A missing text layer is
`needs_ocr`; a password-protected or broken PDF is a typed rejection. Rejections are stored on the
inbox with their stable code and never invent rows.

### price (optional)

Only a source whose document names its own tickers and dates but carries no price needs this hook. It
runs after `parse` and before the store transaction with the signature `price(db, context)`, where
`context` is `{ candidate, parsed, at, prices, rawPath, sourceUrl }`; it prepares the raw bars the store will
read. `house-ptr` requests explicit chart chunks around each printed trade date (ten days before,
forty after, capped at the run instant) and returns `{ errors[], unpriced[] }`. A missing historical
bar stays missing: it is recorded in `price_unpriced_days` and returned as an explicit unpriced
expectation, never filled from an older close. A hook error is a price error, not a lost document. The
hook is optional and validated at registration; a source without one stores normally.

### store

Writes one inbox row and its signal rows inside the intake transaction, then returns:

| Field | Meaning |
|---|---|
| `state` | `parsed`, `needs_ocr`, `rejected` or `superseded` |
| `rejection` | `{ code, message }` for a stored rejection, else `null` |
| `row_keys` | stable per-row ids that were stored |
| `amendment_of` | the accession this document restates, if any |
| `alert_days` | `[{ ticker, day }]` touched by the store, one per ticker and New York day |

`alert_days` is optional and only read for a `parsed` store. The intake seam recounts watchlist alerts
from the stored rows after supersession has landed, so a source only names the ticker/day pairs it
touched and never decides alert eligibility itself. A source that returns none still stores normally;
it simply raises no alert. A late sibling and its ordinary trade share one ticker/day pair and
therefore one alert.

## Descriptor

Every field below is validated at registration. A missing or malformed field throws loudly.

| Field | Type | Meaning |
|---|---|---|
| `id` | kebab-case string | stable, unique source id |
| `label` | optional string | short human label for status and the desk; defaults to `id` |
| `lens` | `insiders` \| `disclosures` \| `positioning` | every allowed kind must share it |
| `provenance_floor` | 0–1 | minimum provenance of the artifact class |
| `lag_kind` | `filing` \| `disclosure` \| `periodic` \| `snapshot` | how lag is produced |
| `eligibility_rule` | registered rule name | scoring asks the rule, never the source id |
| `reliability_discount` | 0–1 | removed from actor reliability |
| `expected_move` | positive number | default when the kind table has no entry |
| `cadence` | `daily` \| `weekly` \| `monthly` \| `manual` | the expected poll rhythm |
| `kinds` | non-empty array | allowlist of `config.KINDS` for the lens |
| `strength_model` | `value_role` \| `band_midpoint` \| `ratio_tiers` | how strength is derived |
| `half_life` | positive number | base decay in days when the kind has no entry |
| `relationship_discount` | 0–1 | posterior-alpha multiplier for a spouse/dependent row |
| `band_cap` | tier 1–5 | band model only: coarse-band ceiling |
| `band_unknown` | tier 1–5 | band model only: strength for an unknown band |
| `band_tiers` | ascending positive numbers | band model only: value-tier edges |
| `ratio_tiers` | ascending positive numbers | ratio model only: threshold-multiple edges |

The House descriptor, as shipped: `provenance_floor 0.75`, `lag_kind disclosure`,
`eligibility_rule committee_fit`, `reliability_discount 0.35`, `expected_move 0.04`,
`strength_model band_midpoint`, `half_life 14`, `relationship_discount 0.8`, `band_cap 4`,
`band_unknown 3`. `sourceFields()` copies the scoring fields onto every stored row, so the scorer
reads the row and never re-resolves the source.

## Eligibility rules

Rules are registered predicates named in snake_case. `always` is built in; `house-ptr` registers
`committee_fit`, which requires a derived committee fit. Scoring and the ledger ask the row's
`eligibility_rule`, so a new source with a different rule needs no scorer edit. A missing rule throws
at score time rather than silently failing open.

## Documents, raw bytes and cursors

- The descriptor's `document.kind` fixes the raw extension; `intake` owns the file name, its SHA-256
  and the store/deletion transaction.
- Every candidate carries a stable `external_id`; the inbox is unique per `(source_id, external_id)`.
- Candidate keys are snake_case (`external_id`, `subject`, `accepted_at`, `report_date`, …), as with
  every JSON/DB key; `candidateKey()` derives the per-row key from the candidate id and row index.
- A cursor is keyed `(source_id, subject)` by the caller. A subject need not be a CIK and may encode
  a source class, so one class cannot hide another.
- An empty, truncated or malformed metadata read must fail discovery closed. A cursor never advances
  past an unfetched candidate.
- A source whose artifact can never produce rows (a scan with no OCR in this chapter) still advances
  its cursor after the terminal `needs_ocr` outcome.

## Health

The nightly run records one `source:<id>` stage with its own status, counts and error. `GET
/api/v1/ingest/status` exposes a `sources[]` array from those stages, and the desk names a failed
source in the ingest line. A House outage is therefore a House stage failure: EDGAR discovery, its
cursors and its candidates continue, and the overall run is `partial`, not `failed`, while another
source remains healthy. An OCC outage is the same shape and never touches the Form 4 or House
stages.

## Calibration backfill

The same contract serves the manual twelve-month backfill (`docs/live/backfill.md`). Each source that
has history walks it: `sec-form4` pages submissions per issuer, and `house-ptr` walks the annual
disclosure indexes and pages inside each year, both paced and resumable at the unfinished unit.
`occ-options` has no free history, so it plans no subject in backfill mode. Every stored row is marked
`calibration = 1`, the run writes no cohort or pick, and the forward ledger starts empty.

The backfill is calibration-only, so its pricing is deliberately frozen: the optional `price` hook
prices a House document before its store, and the nightly pass skips calibration rows, so it cannot
quietly re-price evidence a completed run reported as unpriced. Only a later backfill retry prices
that row. A scan, a malformed PDF and an unresolved filer are counted per-row barriers that never
abort a page. A source-wide index failure leaves that year's progress untouched and other years
continue. A House outage that outlasts the cursor window is recovered with `pnpm backfill`, not with
`pnpm ingest:resume`.

## House PTR access policy

- The House Clerk's disclosure host is public and needs no key, account or contract. Access is under
  **5 U.S.C. app. § 105(c)** for personal, non-commercial use. News and media use qualifies too;
  commercial redistribution, credit-rating use and fundraising do not. A local personal desk is
  squarely inside the boundary, and the fixture PDFs remain the Clerk's.
- Identify with the same declared contact User-Agent as EDGAR (`FarOut/0.2 (personal desk; <contact>)`,
  from `pnpm contact`). The host publishes no rate limit, so the transport paces one request per
  second and the nightly run makes a single index request.
- Discovery is one `GET financial-pdfs/{YYYY}FD.zip` per run. Its XML entry is the only discovery
  input; there is no per-member search and no crawling. The index rebuilds around 09:00 ET.
- Documents are fetched from `ptr-pdfs/{YYYY}/{DocID}.pdf`, one at a time, through the same paced
  transport. There is no Senate eFD source in this chapter (egress-blocked).
- An empty, truncated or malformed index fails the House stage closed and advances no House cursor.

## SEC shares-outstanding float proxy

- There is no paid float feed. The 0.5% short-interest float gate instead reads the SEC XBRL company
  concept `dei:EntityCommonStockSharesOutstanding` for one CIK at a time from
  `https://data.sec.gov/api/xbrl/companyconcept/CIK##########/dei/EntityCommonStockSharesOutstanding.json`.
- The value is the cover-page share count of the latest periodic report. It is a **proxy, not a true
  float**: restricted, insider and other unfloated shares are included, so the true free float is at
  or below it. Every signal that uses it says "SEC shares-outstanding float proxy".
- Known limits, on purpose: the endpoint is the latest undimensioned concept, so a multi-class issuer
  can report only one class there and the count is not a total (Berkshire's response carries its
  Class A count and stops in 2011 while class-dimensioned cover pages are absent). A stale or
  single-class count still beats a silent zero, but read the proxy as an order of magnitude, not an
  exact free float.
- `pnpm floats` visits active CIKs in ticker order, paced by the existing SEC transport at one
  request per second under the declared contact User-Agent. A successful read writes `float_shares`
  and `float_fetched_at`; a name younger than 30 days costs no request, so a rerun resumes an
  interrupted pass and `--limit` bounds one pass.
- A missing concept (403/404) or a malformed body leaves the float unknown (0 to the schema, null to
  the gate), stores no fetched date and is retried next run. A request that keeps failing is counted
  and the pass survives the other names.
- Attribution: U.S. SEC EDGAR, XBRL company-concept API, `dei:EntityCommonStockSharesOutstanding`.
  Access follows the same fair-access policy as the rest of EDGAR: declared contact, one request per
  second, bounded backoff.

## FINRA short-interest access policy

- `api.finra.org` is keyless. FINRA's Website Terms allow "your own non-commercial personal or
  professional use"; the documented API and async file route are the intended automation path. A
  local personal desk is judgment, not a documented safe harbour. FINRA Data is attributed here and
  no bulk file is redistributed.
- The transport declares a browser-shaped, self-identifying User-Agent, paces one request per
  second, backs off on 403/429/5xx, and makes one async bulk pull per cycle. A full cycle is about
  22.5k rows; `limit` tops out at 100,000.
- Discovery is the official Rule 4560 calendar, not a daily poll: settlement is the 15th and last
  business day (the prior business day when needed) and publication is the seventh business day
  after settlement. The cursor is the last settlement taken, subject `publication`, so a rerun does
  not refetch a cycle and a missed publication catches up in order.
- A bulk POST answers 202 with a status link; the link is polled to a signed S3 result (about 12 h
  validity) and those bytes are hashed and retained. A 204 means the derived cycle is not published
  yet. An empty or malformed result is a throw and advances no cursor.
- `pnpm finra:probe` is read-only and validates the endpoint on demand (see the probe section above).
- **Publication-day alert semantics.** A short-interest alert belongs to the *publication* day, never
  the settlement day. The signal's `observed_at` is publication and `informed_at` is settlement, and
  the alert key is `(ticker, publication day)`, so a surge and a drop cannot double-count one cycle.
  Alerts are watchlist-only, need a strength 4–5 threshold row and the same `corroborated_or_high`
  book gate as any positioning row: same-direction evidence from a second lens, or AIX ≥ 72. A cycle
  stored before a close exists waits unpriced; caching the publication-day close and replaying the
  rows alerts it once. A rerun recounts the same key rather than creating a second alert, and a
  calibration row never rewrites a forward night's alert.


## OCC options access policy

- `marketdata.theocc.com` is free, keyless and serves a completed session's report the next business
  day. The source asks for the prior trading session, not today's, so the nightly desk never races
  the publication.
- Three requests per symbol: call volume, put volume and the series list, paced at one per second and
  retried with exponential backoff on `429`/`5xx`. `volume-query` is CSV; `series-search` is
  tab-delimited text. Both raw bodies are wrapped in one JSON cache file per symbol and report day,
  so a rerun spends no request.
- The raw JSON is cached under `data/occ-cache/<report-date>/<SYMBOL>.json`; the intake seam also
  writes a hashed raw copy under `data/raw/`. A `404` and a malformed or thin body are typed
  rejections and the pass continues. A missing spot is not a failure: the observation stores volume
  and series open interest only.
- Options are forward-only. The twelve-month backfill plans no OCC subject and stores no
  calibration option rows.
- Terms: OCC market data is free to fetch keyless for a local personal desk; the redistribution line
  and any per-IP throttle were unread behind Cloudflare, so treat the use as personal until confirmed.
  Attribution: OCC, Market Data Reports (`https://www.theocc.com/market-data/market-data-reports`).
  The volume and series endpoints are
  `https://marketdata.theocc.com/volume-query` and `https://marketdata.theocc.com/series-search`.
- `pnpm occ:probe [SYMBOL]` is the read-only live check; it passes `cacheDir: null`, so a probe never
  warms or rewrites the nightly cache.


## Testing a source

Test at the two agreed seams: the source contract (fake transport plus recorded or synthesized
fixtures) and the HTTP seam. House fixtures live in `test/fixtures/house/` with one case per parser
state and eligibility branch, each carrying its own price bar; `test/house-fixtures.test.js` drives
them all offline. `test/house-backfill.test.js` covers the backfill walk, the pre-store `price` hook
and the explicit unpriced expectation; `test/source-jobs.test.js` proves a fake source runs through
nightly and backfill with no job edit. OCC fixtures live in `test/fixtures/occ/`;
`test/occ-source.test.js` covers the paced cache, the typed `not_found`/`malformed_body`/
`thin_symbol` failures, the spot degradation and the observation upsert, and `pnpm occ:probe [SYMBOL]`
is the read-only live check.

The committed positioning fixture set is the offline edge proof: `test/fixtures/finra/` carries a
quiet cycle, the exact change/float/cover threshold, the `999.99` sentinel, flattened class shares, an
ETF lookalike and a revision/split row; `test/fixtures/occ/` carries a quiet day, both volume
thresholds, thin open-interest coverage and an ETF. `test/positioning-fixtures.test.js` drives every
one through intake, signals, the corroboration gate and the ledger, with no network, and
`test/probes.test.js` proves both probes stay read-only.
