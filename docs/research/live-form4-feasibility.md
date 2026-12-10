# Live Form 4 feasibility for a local paper ledger

Research note, 2026-12-10. Scope: a local, free, personal-use pipeline that ingests SEC Form 4 filings for a bounded US equity universe and keeps a paper ledger on free daily prices. Everything below was verified with live `GET`s unless marked **unknown**; identity was a declared browser-style User-Agent (`Mozilla/5.0 … FarOut-research/0.1`). Fetched pages are treated as data.

Nothing here is legal advice. The SEC can change rates, paths and formats; the policy pages cited are authoritative and should be re-read before building.

## 1. SEC fair access

| Rule | Detail | Source |
|---|---|---|
| User-Agent | Must be declared. Recommended shape is `Sample Company Name AdminContact@example.com`; a browser string plus a contact works. | [Developer FAQ](https://www.sec.gov/about/webmaster-frequently-asked-questions#developers) |
| Rate | Max **10 requests/second per user**, aggregated across all machines; exceeding it can get the IP throttled, and access resumes after the rate stays below the threshold for 10 minutes. | [Privacy and Security Policy](https://www.sec.gov/privacy.htm#security), [Developer Resources](https://www.sec.gov/developer) |
| Politeness | "Use efficient scripting, download only what you need"; no unclassified bots; no support for debugging your code. | [Accessing EDGAR Data](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data) |
| Personal polling | Yes. A local personal tool may poll; there is no key, account or contract. Daily cadence is far under the limit. | Same pages |

Verified: bare `curl` (no declared UA) returns **403** on both `https://www.sec.gov/Archives/edgar/daily-index/...` and `https://data.sec.gov/submissions/...`; adding a declared UA returns **200**. On `data.sec.gov` the API docs also note that **CORS is not supported**, so a browser-only tool cannot call it directly ([EDGAR APIs](https://www.sec.gov/page/edgar-application-programming-interfaces-old)).

## 2. New-filing discovery

Verdicts: **stable/intended** means the SEC documents it as a data-access route; **usable** means it works but is undocumented or rate-shaped; **avoid** means fragile.

| Option | Shape | Verdict |
|---|---|---|
| `data.sec.gov/submissions/CIK##########.json` | Per-issuer JSON. `filings.recent` holds `accessionNumber`, `filingDate`, `reportDate`, `acceptanceDateTime`, `form`, `primaryDocument`, `primaryDocDescription`, `items` (1,001 entries max), plus `filings.files[]` pages (`filingFrom`, `filingTo`, `filingCount`, `name`) for older history. | **Stable/intended** — the SEC calls it a REST API for submissions ([FAQ](https://www.sec.gov/about/webmaster-frequently-asked-questions#developers)). Best fit for a bounded universe. |
| Daily index `company.YYYYMMDD.idx` | Fixed-width text: company name, form type, CIK, date filed, `edgar/data/<cik>/<accession>.txt`. Exists for every business day. | **Stable/intended** — documented index type ([Accessing EDGAR Data](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)). Good safety-net discovery. |
| Daily index `form.YYYYMMDD.idx` | Same columns, sorted by form type; Form 4 and 4/A rows are adjacent. | **Was** stable/documented, but see gap below. |
| Daily index `index.YYYYMMDD.json` | JSON array of `{cik, companyName, formType, dateFiled, fileName, url}` for the whole day. | **Usable, undocumented.** First appears 2026-12-07, the same day `form.idx` and `master.idx` stop appearing. Likely replacement; not yet described on the access page. |
| "Latest Filings" Atom/RSS | `https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&CIK=<cik>&type=4&owner=only&count=40&output=atom`. 100-entry window. `type=4&owner=only` does filter to Form 4; `type=4A` returns nothing (amendments are `4/A`). | **Usable.** The FAQ calls it the fastest route "as close to real time as possible", but it is a search feed, not an API; entries repeat once per role (Issuer/Reporting). |

Live observations that matter:

- `form.idx` / `master.idx` returned **403** for 2026-12-07, 12-08 and 12-09 while `company.*.idx` returned 200 and `index.<date>.json` existed. Treat the per-form index as unreliable today and prefer `company.idx` + submissions JSON.
- Indexes are built after the close: "Indexes incorporating the current business day's filings are updated nightly starting about 10:00 p.m., ET; the process is usually completed within a few hours." Ownership forms accepted after 10:00 p.m. ET roll into the next business day's index ([Accessing EDGAR Data](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)).
- Every index directory and CIK directory publishes `index.json`, `index.xml`, `index.html` for automated crawling; directory browsing is allowed only for CIK/accession directories, not `/Archives/edgar/data/` itself. On 2026-12-10 the `daily-index/2026/QTR4/index.json` still listed no `form.*` or `master.*` after 12/04, while `company.*` ran through 12/09.
- Filing lag after acceptance is typically 1–3 minutes and can grow under load; there is no timestamp for when content becomes available ([FAQ](https://www.sec.gov/about/webmaster-frequently-asked-questions#timestamps)).
- The full submission `.txt` carries `<ACCEPTANCE-DATETIME>` in its SGML header; the daily index carries only a filing date, while submissions JSON carries a UTC `acceptanceDateTime`. Prefer that field for ordering; never assume index date == acceptance.

## 3. Form 4 XML contents

Schema: [EDGAR Ownership XML Technical Specification v5.4](https://www.sec.gov/info/edgar/specifications/ownershipxmltechspec-v5-4.zip) (ZIP mirrored at `/files/edgar/filer-information/specifications/ownershipxmltechspec-v5-4.zip`), with XSDs `ownership4Document.xsd.xml`, `ownership4ADocument.xsd.xml`, `ownershipDocumentCommon.xsd.xml`. 2026 filings observed carry `schemaVersion` `X0609`. Form instructions: [Form 4 PDF](https://www.sec.gov/about/forms/form4.pdf).

Confirmed on a real filing ([908 Devices, accession 0001836988-26-000033](https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml)) and a real amendment ([GMR Solutions 4/A, accession 0001104659-26-134843](https://www.sec.gov/Archives/edgar/data/1654465/000110465926134843/tm2631245-1_4aseq1.xml)).

`schemaVersion` drifts across eras: a 2022 filing carries `X0306` and no 10b5-1 element; 2026 filings carry `X0609`. Parse permissively, keyed on `documentType`, and never hard-require elements added later.

| Concept | Exact XML | Notes |
|---|---|---|
| Root | `ownershipDocument` | sequence per XSD |
| Schema version | `schemaVersion` | e.g. `X0609` |
| Form type | `documentType` | `4` or `4/A` |
| Reporting period | `periodOfReport` | `xs:date` |
| Original submission (amendments) | `dateOfOriginalSubmission` | 4/A only |
| Issuer | `issuer/issuerCik`, `issuerName`, `issuerTradingSymbol` | CIK is zero-padded, 10 digits |
| Reporting owner | `reportingOwner/reportingOwnerId/rptOwnerCik`, `rptOwnerName`; `reportingOwnerRelationship/isDirector|isOfficer|isTenPercentOwner|isOther`, `officerTitle`, `otherText` | `reportingOwner` occurs **1–10** times (joint filings) |
| 10b5-1 flag | `aff10b5One` | mandatory document-level boolean; observed as `1`/`0`, schema allows `true`/`false`. Plan adoption date lives in a footnote |
| Non-derivative table | `nonDerivativeTable/nonDerivativeTransaction` (or `nonDerivativeHolding`) | up to 30 rows; Table I |
| Derivative table | `derivativeTable/derivativeTransaction` (or `derivativeHolding`) | up to 30 rows; Table II; adds `conversionOrExercisePrice`, `exerciseDate`, `expirationDate`, `underlyingSecurity/underlyingSecurityTitle`, `underlyingSecurityShares\|Value` |
| Security | `securityTitle/value` | |
| Transaction date | `transactionDate/value` (+ optional `footnoteId`) | `xs:date` |
| Code | `transactionCoding/transactionCode` | see list below |
| Amounts | `transactionAmounts/transactionShares/value`, `transactionPricePerShare/value`, `transactionAcquiredDisposedCode/value` (`A`/`D`) | price may be `0` or absent for grants |
| Post-transaction | `postTransactionAmounts/sharesOwnedFollowingTransaction/value` | |
| Ownership nature | `ownershipNature/directOrIndirectOwnership/value` (`D`/`I`), `natureOfOwnership/value` | |
| Timeliness | `transactionTimeliness/value` (`E`/`L`, may be empty) | empty is treated as on-time |
| Footnotes / signature | `footnotes/footnote[@id]`, `ownerSignature/signatureName|signatureDate` | |

`TRANS_CODE_PICKLIST` is the literal pattern `A|C|D|E|F|G|H|I|J|L|M|O|P|S|U|W|X|Z` ([XSD `ownershipDocumentCommon.xsd.xml`](https://www.sec.gov/info/edgar/specifications/ownershipxmltechspec-v5-4.zip)). Two markers on the paper form are **not** code values in XML: `K` (equity swap) is the sibling boolean `transactionCoding/equitySwapInvolved`, and `V` (voluntary early report) is `transactionTimeliness` `E`. Meanings from instruction 8 of the [Form 4](https://www.sec.gov/about/forms/form4.pdf):

- `P` open-market/private purchase; `S` open-market/private sale
- `A` Rule 16b-3(d) grant/award; `D` disposition to issuer under 16b-3(e); `F` tax/exercise-price withholding; `I` discretionary 16b-3(f); `M` exercise/conversion of a derivative
- `C` conversion; `E`/`H` derivative expiry; `O`/`X` out-of/at-or-in-the-money exercise
- `G` bona fide gift; `L` small acquisition 16a-6; `W` will/descent; `Z` voting trust
- `J` other (describe, always with a footnote); `U` tender in change of control. `K` and `V` are never code values in XML (see above).

Observed in a 24-filing sample on 2026-12-04: `P`, `S`, `A`, `M`, `F`, `G`, `C`; filings routinely carry several rows (`MSMSMM` in one filing) and some carry active derivative transactions.

Parsing path: fetch the accession directory's `index.json`, take the `.xml` entry that is **not** under `xslF345X0N/`, or fetch the full `.txt` and extract the `<XML>` document. `primaryDocument` in submissions JSON can point at the XSL-rendered copy (`xslF345X06/...xml`), which is HTML-ish, not the raw XML.

## 4. CIK-to-ticker mapping

- Official files: [`company_tickers.json`](https://www.sec.gov/files/company_tickers.json) (`{"0":{"cik_str":…,"ticker":…,"title":…}}`) and [`company_tickers_exchange.json`](https://www.sec.gov/files/company_tickers_exchange.json) (`data: [[cik, name, ticker, exchange]]`). Both fetched 200 with a declared UA; `company_tickers.json` `Last-Modified` was 2026-12-08, so refresh is frequent.
- Cadence: the FAQ only says "We periodically update the file but do not guarantee accuracy or scope" ([FAQ](https://www.sec.gov/about/webmaster-frequently-asked-questions#ticker-cik)).
- Neither file is authoritative for a symbol's current listing status; tickers are reused and multi-class issuers appear once per class. Cross-check `issuerTradingSymbol` in the filing and keep the CIK as the join key.

## 5. Free daily prices

Both are keyless. Neither is an official API with an SLA.

### Stooq CSV: `https://stooq.com/q/d/l/?s=aapl.us&i=d`

- Intended columns are `Date,Open,High,Low,Close,Volume`, one row per day; symbol suffix `.us`; `i=d` daily. No adjusted-close column, so splits (and any dividend adjustment Stooq applies) are an **unknown** to be checked against the raw OHLC series.
- Reliability today: the endpoint no longer serves CSV directly to a plain client. It returns an HTML page with a SHA-256 proof-of-work challenge ("This site requires JavaScript to verify your browser") and sets an `auth` cookie via `POST /__verify` with `c` and `n`. Solving the PoW in PowerShell (4 leading hex zeros, ~12.7k iterations, 142 ms, verify **200 "ok"**) still left `GET /q/d/l/...` at **200 `text/plain` "Access denied"** (13 bytes), with and without browser headers and Referer. The HTML chart page `/q/d/?s=aapl.us` does load with the cookie. Verdict: **works in a browser, unreliable headless today**; budget for the PoW plus a possible Access-denied fallback.
- Terms/licensing were not retrievable today (challenge page); treat as free-for-personal-use, no redistribution guarantee. **Unknown.**

### Yahoo chart: `https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=5d&interval=1d`

- Verified 200 with a browser UA: `chart.result[0].meta` (symbol, exchange, currency, timezone, regularMarketPrice), `timestamp[]` (epoch seconds), `indicators.quote[0].{open,high,low,close,volume}`, `indicators.adjclose[0].adjclose`. `range=1y` returned 252 rows. `events=div,split` returns `events.dividends` with `amount` and `date`, so corporate actions are recoverable.
- Bad symbol returns HTTP 404 with a JSON error. Bare `curl` UA returned **429**; a browser UA returned 12/12 200s in rapid succession. Send a browser UA and pace requests.
- `adjclose` is split/dividend adjusted; `close` is the as-traded print. For a paper ledger, value positions with `close` and adjust the share count on splits, or use `adjclose` only for return series — do not mix the two.
- The older `v7/finance/download` CSV now returns **401 "User is not logged in"**; use `v8/chart`.
- Undocumented/unofficial: no key, no contract, no versioning promise.

## 6. Abuse and edge cases

1. **Amendments (`4/A`).** A 4/A can restate and even withdraw rows (the sampled 4/A removed an erroneous `F` disposition and repeated an unchanged sale "solely for completeness"). Keep the original, mark it superseded by accession and `dateOfOriginalSubmission + periodOfReport + owner`, and build the ledger from the newest non-superseded document. Do not sum original + amendment.
2. **Issuer/owner duplicate rows.** One accession is listed once per filer role in `company.idx` and in the RSS feed (e.g. the 4/A above appeared under both issuer CIK 1898718 and owner CIK 1654465). Deduplicate on `accessionNumber`, and resolve the issuer from `issuerCik`, not from the index row's CIK.
3. **Multiple reporting owners.** `reportingOwner` may repeat up to 10 times for joint filings; one accession then describes one joint event. Emit one event per owner with a shared `accession`, or one event with an owner array; never one event per owner *and* per transaction without a compound key.
4. **Multiple transactions per filing.** Up to 30 rows per table, routinely several. The unit of record is the transaction row, keyed by `(accession, table, row_index)` — not the filing.
5. **Derivative vs non-derivative.** An option exercise typically appears as `M` on the derivative table plus an `A`/`S`/`F` on the non-derivative table for the underlying shares. Count cash-flow codes (`P`, `S`) from the non-derivative table only; treat `M`/`C` as conversions. Otherwise one exercise looks like a purchase plus an acquisition.
6. **Late filings.** Form 4 is due before the end of the second business day after the transaction ([Form 4, General Instruction 1](https://www.sec.gov/about/forms/form4.pdf)). `transactionTimeliness` `L` (or empty with a filing date well past `transactionDate + 2 business days`) signals lateness; late filings still contain valid transactions — flag, do not drop.
7. **Non-trades.** `A` (RSU grants), `F` (withholding), `G` (gifts), `M` (option exercise) are not open-market flow. Map codes explicitly and keep a per-code direction/exclusion table.
8. **Zero/absent prices.** Grants and conversions often report `0` or omit `transactionPricePerShare`; fall back to the close on `transactionDate` only when the code is `P`/`S`, and record the fallback.
9. **10b5-1.** The flag is document-level and did not exist before the 2023 schema: a 2022 filing checked today carried `schemaVersion` `X0306` and no `aff10b5One` at all, while 2026 filings carry `X0609`. Read the flag as `1|0|true|false`, tolerate its absence, and take the plan date from the footnote, not the flag.
10. **Post-acceptance corrections and deletions.** Corrections processed during a business day appear in that evening's index; deletions on later days are not retroactively applied to older indexes, and only archives rebuilt on Saturday mornings pick them up ([Accessing EDGAR Data](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)). A daily poll can therefore meet a 403/404 for a previously seen accession; tolerate it.
11. **Ticker reuse / delisting.** A ticker can be reassigned; anchor everything on CIK and keep `issuerTradingSymbol` as data, not as the key. Skip prices after delisting rather than carrying the last close forward.

## Recommended approach

Ingest:

1. Resolve the universe to CIKs once from `company_tickers_exchange.json`, restricted to the exchanges you care about; store `(cik, ticker, first_seen, last_seen)` and refresh daily.
2. Poll `data.sec.gov/submissions/CIK##########.json` for those CIKs (one request per issuer per run, ~1 req/s). From `filings.recent` take `form in {4, 4/A}` with `acceptanceDateTime > cursor`; page via `filings.files[]` only for backfill.
3. As a safety net for missed filings, fetch `company.YYYYMMDD.idx` after ~23:00 ET and keep rows whose form type is `4`/`4/A` and whose issuer CIK (resolved from the XML) is in the universe. Fall back to `index.YYYYMMDD.json` if `company.idx` thins out.
4. Fetch the accession `index.json`, choose the raw XML, parse against the v5.4 XSD, and upsert one row per transaction under `(accession, table, row_index)`. Store `documentType`, `aff10b5One`, all owners, and `dateOfOriginalSubmission`.
5. Apply amendment supersession before scoring; expose a `superseded_by` pointer rather than deleting.

Prices:

1. Primary: Yahoo `v8/chart` with `range=1y&interval=1d&events=div,split`, browser UA, one request per ticker after the close, cached to disk with the retrieval timestamp.
2. Secondary: Stooq CSV behind the PoW/`auth` cookie flow, used only to backfill gaps or cross-check; if it stays inaccessible, the ledger still works on Yahoo alone.
3. Store raw OHLC + `adjclose` + events. Value the ledger on `close` with split-adjusted share counts; never mix adjusted and unadjusted prices in one calculation.

Operational: single-flight job, 1 request/second to `sec.gov`/`data.sec.gov` (10× headroom), exponential backoff on 403/429, `User-Agent: FarOut/0.1 (personal research; you@example.com)`, and a persisted cursor per issuer. `data.sec.gov` needs a server-side fetch because it sends no CORS headers.

## Explicit unknowns

- Whether `index.YYYYMMDD.json` is the permanent replacement for `form.idx`/`master.idx`; no SEC page documents it, and the 12/07–12/09 gap could still be a transient backlog.
- Stooq's terms for automated/personal CSV use, and why a PoW-verified client is still refused; the CSV column/`adjclose` semantics could not be re-verified today.
- Yahoo's tolerance envelope beyond 12 rapid requests, and its formal terms for non-commercial use.
- Long-run stability of `data.sec.gov` keyless access; docs promise nothing beyond the 10 req/s policy.
- Older Form 4 schema versions (pre-`X0609`) — the 2023 10b5-1 fields are absent there; a backfill older than 2023 needs the older XSDs.

## Verification log (2026-12-10, UTC)

| Endpoint | Status | Note |
|---|---|---|
| `sec.gov/about/webmaster-frequently-asked-questions` | 200 | rate, UA, ticker files |
| `sec.gov/search-filings/.../accessing-edgar-data` | 200 | index timing, PAC, directory `index.json` |
| `sec.gov/privacy.htm` | 200 | 10 req/s, 10-minute recovery |
| `sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261209.idx` | 403 | absent; `company.20261209.idx` = 200 |
| `.../index.20261209.json` | 200 | 853 KB array, fields verified |
| `data.sec.gov/submissions/CIK0001555279.json` | 200 | `recent` fields verified |
| `data.sec.gov/submissions/CIK0000320193.json` | 200 | `files[]` pagination verified |
| `sec.gov/files/company_tickers.json` | 200 | `Last-Modified` 2026-12-08 |
| Example Form 4 XML / 4/A XML | 200 | tags, codes, `aff10b5One` verified |
| `stooq.com/q/d/l/?s=aapl.us&i=d` | 200 HTML | challenge; after PoW 200 "Access denied" |
| `query1.finance.yahoo.com/v8/finance/chart/AAPL` | 200 | `adjclose`, events; bare-curl UA 429; bad symbol 404 |

## Sources

- SEC Developer FAQ: <https://www.sec.gov/about/webmaster-frequently-asked-questions#developers>
- SEC, Accessing EDGAR Data: <https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data>
- SEC Privacy and Security Policy: <https://www.sec.gov/privacy.htm#security>
- SEC Developer Resources: <https://www.sec.gov/developer>
- EDGAR APIs: <https://www.sec.gov/page/edgar-application-programming-interfaces-old>
- Daily index root: <https://www.sec.gov/Archives/edgar/daily-index/>
- RSS documentation: <https://www.sec.gov/about/secrss.shtml>
- Ownership XML Technical Specification v5.4: <https://www.sec.gov/info/edgar/specifications/ownershipxmltechspec-v5-4.zip>
- Form 4 instructions: <https://www.sec.gov/about/forms/form4.pdf>
- Example filing: <https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml>
- Example amendment: <https://www.sec.gov/Archives/edgar/data/1654465/000110465926134843/tm2631245-1_4aseq1.xml>
- Stooq CSV: <https://stooq.com/q/d/l/?s=aapl.us&i=d>
- Yahoo chart: <https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=5d&interval=1d>
