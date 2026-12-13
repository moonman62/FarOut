# Free primary sources for short interest and options positioning

Research note, 2026-12-13. Scope: what a local, personal, non-commercial pipeline can lawfully get, free and keyless, for US equity short interest, options positioning and off-exchange share. Every URL below was hit with a live `GET`/`POST` using a declared browser User-Agent (`Mozilla/5.0 … FarOut-research/0.1`) unless the row says otherwise; pages are treated as data. Publication lags are quoted from the publisher, then checked against what the endpoints actually served.

Nothing here is legal advice. Rule 4560 dates, FINRA's file plumbing and OCC endpoints change; re-read the cited pages before building.

Headline: **the only free, machine-readable, per-security short interest feed that covers every venue is FINRA's `consolidatedShortInterest` API, and it is 7 business days stale by rule.** Exchange "detail" files are paywalled subscriptions; the free exchange artefacts are per-symbol web APIs (Nasdaq) and venue aggregates (NYSE). Options are the opposite: OCC gives per-symbol put/call *volume* and per-series *open interest* next business day for free, while CBOE gives only market-wide ratios. There is no free per-symbol implied-volatility feed; a skew proxy must be built from OCC strikes/OI.

## 1. FINRA short interest

| Item | Fact | Source |
|---|---|---|
| Rule | FINRA Rule 4560; firms report short positions in **all customer and proprietary accounts in all equity securities** twice a month | [Short Interest Reporting](https://www.finra.org/filing-reporting/regulatory-filing-systems/short-interest) |
| Settlement dates | 15th and last business day; if the 15th is not a settlement date, the **previous business day** (2026-11-13 is the mid-Nov cycle because the 15th was a Sunday) | [Same page](https://www.finra.org/filing-reporting/regulatory-filing-systems/short-interest), [Data glossary](https://www.finra.org/finra-data/browse-catalog/equity-short-interest/data/glossary) |
| Reporting due | **6:00 p.m. ET, second business day after settlement** | [Same page](https://www.finra.org/filing-reporting/regulatory-filing-systems/short-interest) |
| Publication lag | Compiled and published **on the 7th business day after settlement**. 2026-11-30 settlement → 2026-12-09 publication; 2026-12-15 → 2026-12-24 | [About Equity Short Interest](https://www.finra.org/finra-data/browse-catalog/equity-short-interest), [schedule](https://www.finra.org/filing-reporting/regulatory-filing-systems/short-interest) |
| Observed effect | Settlement 2026-11-30 was fully published and fetchable on 2026-12-13; settlement 2026-12-15 returned `204` (not yet published) | Verification log |
| Format | JSON only. `Accept: text/csv` is rejected: `Dataset does not support user requested text/csv format` | Verified |
| Harvest route | `POST https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest`, keyless, JSON body with `compareFilters` on the partition key `settlementDate` | Verified |
| Bulk | `{"limit":100000,"async":true,…}` → `202` + `checkStatusLink`; polling returns `status:"complete"` and a signed S3 `resultLink` (≈12 h expiry). Headers advertise `record-limit: 5000`, `record-max-limit: 100000`; 2026-11-30 held **22,555 rows** | Verified |
| Sort/filter quirk | Sorting requires `EQUAL` on the partition key; `?sortFields=settlementDate` alone is a `400`, and query-string filters are ignored — the filter must be in the POST body | Verified |
| Coverage | All exchange-listed and OTC. `marketClassCode` in the 2026-11-30 file: OTC 2,115 · NNM 949 · NYSE 706 · ARCA 445 · SC 393 · BZX 326 · AMEX 62 · **TXSE 4** | Verified |
| Historical bulk | OTC **only**, from 2014: `https://otce.finra.org/otce/assets/archives/equityShortInterest/shrt{YYYY}{DD}{MM}.txt` — needs `Referer: https://otce.finra.org/otce/EquityShortInterest/staticArchives` and `Accept: text/plain`, otherwise the SPA shell comes back | Verified on `shrt20192806.txt` |
| Archive field layout | Pipe-delimited, no header: `issueName\|issueSymbolIdentifier\|marketCategoryCode\|currentShortShareNumber\|previousShortShareNumber\|percentageChangefromPreviousShort\|changePercent\|averageShortShareNumber\|daysToCoverNumber`. `averageShortShareNumber` is average **daily volume**; `percentageChangefromPreviousShort` is the absolute change | Verified |

Live field layout (JSON, settlement 2026-11-30):

| Field | Meaning |
|---|---|
| `symbolCode`, `issueName` | Security identity — **class shares are flattened** (`BRKA`, `BRKB`), no separator |
| `marketClassCode`, `issuerServicesGroupExchangeCode` | Listing venue / tape |
| `settlementDate`, `accountingYearMonthNumber` | Cycle (`2026-11-30`, `20261130`) |
| `currentShortPositionQuantity`, `previousShortPositionQuantity`, `changePreviousNumber`, `changePercent` | Short interest and deltas |
| `averageDailyVolumeQuantity`, `daysToCoverQuantity` | ADV window = (previous settlement + 1) to current settlement; `999.99` is the N/A sentinel when ADV is 0 |
| `stockSplitFlag` (`S`), `revisionFlag` (`R`) | Split in cycle / prior cycle restated — 95 and 2 rows respectively on 2026-11-30 |

Access: keyless, no account. The interactive grid keeps five rolling years; archives are OTC-only, so **pre-2014 and venue-detail history do not exist for free**.

## 2. Exchange short interest files

| Venue | Free artefact | Detail file |
|---|---|---|
| NYSE | Venue-level aggregate workbook `https://www.nyse.com/publicdocs/nyse/data/NYSE_Group_Consolidated_Short_Interest.xls` (`200`, `application/vnd.ms-excel`); totals only, per NYSE / Arca / American | **Subscription.** `EQY_US_NYSE_REF_SHORTINT_NEW_yyyymmdd` in txt/xls/xml, via SFTP (`sftp.nyse.com`, source-IP + SSH key) or S3 `nyse.taq.prod.rawfiles/21_NYSE_GROUP_SHORT_INTEREST`; issued 2:00 p.m. ET on the release date ([spec v1.7](https://www.nyse.com/publicdocs/nyse/data/NYSE_Group_Short_Interest_Client_Specification_v1.7.pdf)) |
| NYSE detail fields | — | `Stock_Symbol`, `Standard_Suffix`, `CUSIP`, `Primary_Market` (`N`/`A`/`P`/`M` = NYSE Texas), `Revision_Indicator`, `Split_Indicator`, **`Free_Float`**, current/previous position, ADV, days to cover |
| Nasdaq | Per-symbol JSON: `https://api.nasdaq.com/api/quote/{SYMBOL}/short-interest` — 24 settlement dates, `interest`, `avgDailyShareVolume`, `daysToCover` | **Subscription.** Comma-delimited `.txt` over SFTP; NasdaqTrader states "released after 4:00 p.m., ET, on the dissemination date" and firmware-only access ([Short Interest](https://www.nasdaqtrader.com/Trader.aspx?id=ShortInterest)) |
| Nasdaq completeness | Class shares return **0 rows** for `BRK.A`, `BRK-A`, `BRK.B`, `BRKB` even though FINRA carries `BRKA`/`BRKB` | Verified |

Neither exchange publishes an independent free file for its own listed names. NYSE's `Free_Float` is the only free float field in the whole set and is behind the subscription; Nasdaq's JSON has no float.

## 3. Options volume, open interest and skew

OCC (free, keyless, contract-level, T+1):

| Endpoint | Shape | Lag |
|---|---|---|
| `https://marketdata.theocc.com/volume-query?reportDate=YYYYMMDD&format=csv&volumeQueryType=O&symbolType=O&symbol=IBM&reportType=D&accountType=ALL&productKind=OSTK&porc=C` | `quantity,underlying,symbol,actype,porc,exchange,actdate` — one row per account type (C/F/M) per exchange per side; `porc=C\|P`, `accountType=ALL` sums | 2026-12-11 data served on 2026-12-13 |
| `https://marketdata.theocc.com/series-search?symbolType=U&symbol=IBM` | Every series with `Call`/`Put` **open interest** and position limit, fixed-width/tab | Same |
| `https://marketdata.theocc.com/daily-open-interest?reportDate=12/11/2026&action=download&format=csv` | Market-wide calls/puts/total OI by equity, index, debt, futures | Same |
| `https://marketdata.theocc.com/onn-volume-download?productKind=options&reportType=D&reportDate=YYYYMMDD&reportFormat=percent&issues=all&reportView=raw` | 1.35 MB, tab-delimited, all underlyings; percentages by account type; `reportFormat=raw\|csv` are **rejected** | Same |

There is **no free per-symbol OI bulk file**: contract OI is per-symbol via `series-search`, so a universe refresh costs one request per name. `daily-open-interest` is aggregate only — passing `symbol=` changes nothing.

CBOE (free):

- Daily market statistics `https://www.cboe.com/us/options/market_statistics/daily/` is a Next.js page; volume/open interest and every put/call ratio are embedded in the RSC payload, by category (index, ETP, equity, VIX, SPX…). No CSV endpoint for the current day.
- Ratio CSVs exist (`https://cdn.cboe.com/resources/options/volume_and_call_put_ratios/totalpc.csv`, `equitypc.csv`, `etppc.csv`, `indexpc.csv`, `spxpc.csv`, `vixpc.csv`) but are **stale: last rows 2019-10-04**; the `*archive.csv` siblings end 2012. Treat CBOE CSVs as history, the page payload as the live source.
- `cdn-api.cboe.com/api/global/delayed_quotes/options/AAPL.json` (15-minute delayed quotes + IV) **403s from this egress** behind Cloudflare on a plain client — cited but not verified here.
- Monthly per-symbol volume ranks survive as `.xlsx` only through 2019 (`cdn.cboe.com/resources/options/volume_archive/2019/…`).

**Skew proxy**: OCC `series-search` gives strike, expiry and per-side OI, so an OI-weighted put/call ratio bucketed by moneyness (needs spot from the price feed) is buildable free. Any true IV term structure needs the blocked CBOE quote API or a paid feed.

## 4. Off-exchange / dark pool

FINRA OTC Transparency publishes ATS and non-ATS equity volume via `POST https://api.finra.org/data/group/otcMarket/name/weeklySummary` (spec: [OTC Transparency API v0.4](https://www.finra.org/sites/default/files/OTC-Transparency-Data-File-Download-API-v04.pdf)).

| Item | Fact |
|---|---|
| Lag | NMS **Tier 1**: two-week delay. All other NMS + OTC: **four-week delay**. Monthly non-ATS and ATS blocks: one month, first Monday |
| Partition | `weekStartDate` (Monday); sorting needs `EQUAL` on it |
| Fields | `issueSymbolIdentifier`, `issueName`, `marketParticipantIdentifier`/`Name` (ATS MPID or "De Minimis"), `tierIdentifier` (`T1`/`T2`/`OTCE`), `productTypeCode`, `totalWeeklyTradeCount`, `totalWeeklyShareQuantity`, `summaryTypeCode` (`ATS_W_SMBL_FIRM`, `ATS_W_SMBL`, `OTC_W_SMBL…`), `initialPublishedDate`, `lastReportedDate` |
| Format | JSON only — the spec advertises CSV, the API answers `400` |
| Aggregation | Firms averaging <200 trades/day are pooled as "De Minimis Firms" and lose attribution; per-security pooling applies below the same threshold |
| Gotcha | Partition filters kept returning `204` for known-good weeks (2026-11-09 … 2026-12-07) during this session, while the unfiltered dataset served 2023-11 rows; use `limit`/`offset` paging or an explicit date range until the filter form is re-derived |

As a dark-pool **ratio** this needs a denominator: total consolidated share volume. FINRA's Reg SHO daily files (`https://cdn.finra.org/equity/regsho/daily/CNMSshvolYYYYMMDD.txt`, `200`, 548 KB, short **volume** not interest) are same-day and are the natural same-publisher denominator; SIP volume is the alternative.

## 5. Fields needed per signal

| Signal | Required fields | Free source | Quality caveat |
|---|---|---|---|
| Short interest level / change | `symbol`, `settlement_date`, `publication_date`, `short_interest`, `previous_short_interest` | FINRA `consolidatedShortInterest` | 7 business-day lag; class shares flattened; `999.99` sentinel |
| Days to cover | `average_volume`, `days_to_cover` | Same | ADV is FINRA's own window, null→0 in practice, sentinel at 0 |
| Short interest % of float | `float` or `shares_outstanding` | NYSE `Free_Float` (subs) or SEC XBRL `dei:EntityCommonStockSharesOutstanding` via `https://data.sec.gov/api/xbrl/companyconcept/CIK##########/dei/EntityCommonStockSharesOutstanding.json` (`200`, verified) | XBRL is quarterly, cover-page dated, split-unaware; never mix with a stale float |
| Options pressure | `put_volume`, `call_volume`, `observation_date` | OCC `volume-query` (`porc=C`/`P`) | Per-symbol, per-exchange; T+1 |
| Options stock | `call_oi`, `put_oi` per expiry/strike | OCC `series-search` | One request per symbol; heavy near expiry |
| Skew proxy | OI by moneyness bucket + `spot` | OCC `series-search` + price feed | Needs spot; OI is 1 day old by construction |
| Regime context | market put/call ratio, total OI | CBOE page payload, OCC `daily-open-interest` | Market-wide only |
| Off-exchange share | ATS + non-ATS weekly shares, consolidated volume | FINRA `weeklySummary` + Reg SHO volume | 2–4 week lag; de minimis pooling |
| Join keys | `cik`, `cusip`, `ticker`, `exchange`, `first_seen`/`last_seen` | SEC `company_tickers_exchange.json`, NYSE `CUSIP` | Tickers are reused; CIK/CUSIP is the key |

Every row must carry its own `observation_date` and `publication_date`; the two are different by 7 business days (SI) and 10–28 calendar days (OTC transparency), and scoring must read only data whose `publication_date` precedes the signal date.

## 6. Legal and rate constraints

- FINRA Website Terms: content is for "your own **non-commercial** personal or professional use"; restrictions include bulk monitoring/copying by data-gathering tools, bypassing volume/frequency limits, and "voluminous, excessive, or repetitive requests" ([Terms of Use](https://www.finra.org/terms-of-use)). The API and file downloads are the intended automation path, so a local personal puller sits inside the purpose but not inside a literal reading of the scraping clause — **judgement, not a documented safe harbour**.
- FINRA Data positions itself as "non-commercial use of data" ([FINRA Data](https://www.finra.org/finra-data)).
- OTC Transparency carries an explicit attribution clause: attribution "in the following, or a substantially similar format: OTC Transparency data is provided via http://www.finra.org/industry/OTC-Transparency and is copyrighted by…" ([ATC download page](https://otctransparency.finra.org/otctransparency/AtsDownload)).
- No published numeric rate limit was found for `api.finra.org` (**unknown**). Observed mechanics: 100,000-row ceiling, JSON only, async for bulk. Pace at ~1 request/second and one bulk pull per cycle.
- OCC reports are free to fetch keyless; the formal free/paid line and redistribution terms are set by OCC Market Data and could not be rendered today (`www.theocc.com` serves Cloudflare interstitials to plain clients) — **unknown**.
- NYSE detail and Nasdaq SFTP are proprietary market data under subscription; free web/API artefacts are not licensed for redistribution.
- CBOE content is "subject to the Terms and Conditions of Cboe Websites" per the CSV preambles; the live site blocks plain clients at `cdn-api.cboe.com`.
- SEC endpoints are out of scope here except for XBRL; they need a declared UA and ≤10 req/s ([SEC policy](https://www.sec.gov/privacy.htm#security)).

## 7. Edge cases

1. **Splits.** FINRA flags the cycle (`stockSplitFlag: S`, 95 rows on 2026-11-30) and the glossary says ADV is "Total Volume or **Adjusted Volume in case of splits**". Positions are as-reported on the settlement date, so a split after publication makes stored share counts wrong — store the flag and restate, do not divide silently.
2. **Class shares / ETFs.** FINRA flattens `BRK.A` → `BRKA`, `BRK.B` → `BRKB`, and `issueName` for `BRKA` is a bare "Berkshire Hathaway Inc."; 394 symbols exceed 5 characters and BRK-prefixed ETFs (`BRKC`, `BRKL`, `BRKW`) sit next to them. Nasdaq's per-symbol API returns zero rows for all BRK forms. Match on CIK/CUSIP, never on a prefix.
3. **Ticker reuse.** `symbolCode` is a label; a delisted name's ticker reappears on a new issuer. Keep `(cik, ticker, first_seen, last_seen)` and refuse to score a symbol whose CIK changed inside the lookback.
4. **Semimonthly gaps, not a daily series.** Cycles are 15th and last business day, so every SI value is 14–17 days apart and 7 business days old on arrival. A "days since last print" field is mandatory; a 7-day-old print must not read as today's positioning.
5. **Options expiries.** Third-Friday and month-end expiries drop OI to ~0 on the Monday after; a raw total-OI skew proxy inverts around expiry. Bucket by DTE bands and exclude series with `dte < 2`, or the signal is calendar, not positioning.
6. **Zero OI / zero volume.** OI legitimately hits 0 on far wings and newly listed strikes; `series-search` lists them. Treat 0 OI as "no stock", not as missing data, and never compute a ratio with a zero denominator.
7. **Sentinel values.** `daysToCoverQuantity = 999.99` (3,796 of 22,555 rows) and `averageDailyVolumeQuantity = 0` (2,901 rows) mean "no ADV". The glossary's display rule (1.00 for ≤1, N/A for 0) is presentation only — the API ships the sentinels.
8. **Revisions.** `revisionFlag: R` (2 rows) restates the previous cycle; also `lastReportedDate` in OTC transparency moves after `initialPublishedDate`. Upsert by cycle and keep the old row, or backtests leak.
9. **Halts and delistings.** A halted or delisted name keeps printing 0 or stale SI while the price freezes; gate on the price feed's last trade date and skip rather than carry forward.
10. **Trade-count-only transparency.** `weeklySummary` gives trades and shares, not a share of consolidated volume; the de minimis pool absorbs small firms, so a symbol's ATS number can move because a firm crossed the 200-trade threshold, not because flow moved.
11. **Booleans that look numeric.** `stockSplitFlag` and `revisionFlag` are `null` on almost every row; test for `S`/`R`, never truthiness.

## Recommended source set and cadence

| Purpose | Source | Cadence |
|---|---|---|
| Short interest (all venues) | `POST api.finra.org …/consolidatedShortInterest`, async, one job per cycle | Once per cycle, on the **official publication date** in FINRA's schedule (never poll daily for it); 100,000-row async pull |
| SI cross-check | `api.nasdaq.com/api/quote/{sym}/short-interest` for Nasdaq names | Same cycle, sampled, to catch FINRA flattening/misses |
| Float / shares | SEC XBRL `dei:EntityCommonStockSharesOutstanding`; upgrade to NYSE `Free_Float` only if the subscription is bought | Quarterly, refreshed on new 10-Q/10-K |
| Options volume | OCC `volume-query`, `porc=C` and `porc=P`, `accountType=ALL` | Daily after ~08:00 ET (T+1), one request per universe symbol |
| Options stock | OCC `series-search` | Weekly, plus the day after any expiry |
| Market context | CBOE daily page payload, OCC `daily-open-interest` | Daily |
| Off-exchange | FINRA `weeklySummary` + `cdn.finra.org` Reg SHO daily volume | Weekly, respecting the 2/4-week lag |

Operational: single-flight jobs, ~1 req/s, exponential backoff on `403`/`429`, declared UA, raw payloads cached to disk with retrieval timestamps, per-source cursors keyed by `(source_id, subject)`, and a `publication_date` column that scoring filters on.

## Explicit unknowns

- Whether FINRA ships current-cycle **bulk files** anywhere: the catalog's file grid implies files, but `cdn.finra.org/equity/otcmarket/biweekly/shrt{YYYYMMDD}.*` and every naming variant tried returned an S3 `AccessDenied`; only the API and the 2014+ OTC archive paths were proved.
- The finra.org file-listing page is JS-driven and Cloudflare-fronted; the exact name scheme for post-2019 archives was not recovered.
- FINRA's numeric API rate limit, concurrency ceiling, and whether `limit`/`offset` paging or `async` is required above the 5,000-row default.
- Why `weeklySummary` `EQUAL` filters on `weekStartDate` return `204` while unfiltered reads work; whether the partition key moved off `weekStartDate` after 2023.
- OCC free-tier terms, redistribution rights, and any per-IP throttle; `www.theocc.com` policy pages were behind Cloudflare challenges all session.
- Whether `cdn-api.cboe.com` works from a residential IP or needs a session cookie; the 15-minute delayed IV feed is the only free skew shortcut and it is unverified.
- Pre-2014 short interest for listed names is OTC-only in the archive, so long-horizon SI backtests for NYSE/Nasdaq names have no free history.

## Verification log (2026-12-13, UTC)

| Endpoint | Status | Note |
|---|---|---|
| `finra.org/filing-reporting/…/short-interest` | 403 direct / 200 via proxy | due/publication tables, 2026–2027 |
| `finra.org/finra-data/browse-catalog/equity-short-interest` | 200 via proxy | "7th business day", 5 rolling years, OTC-only archives |
| `POST api.finra.org …/consolidatedShortInterest` (`settlementDate=2026-11-30`) | 200 | 22,555 rows via async; field set, `marketClassCode` mix |
| `…=2026-12-15` | 204 | cycle not yet published (due 2026-12-24) |
| `otce.finra.org/…/shrt20192806.txt` + Referer | 200 `text/plain` | 536 KB, pipe layout, 999.99 sentinels |
| `cdn.finra.org/equity/otcmarket/biweekly/shrt*` | 403 | S3 `AccessDenied` on every name variant |
| `cdn.finra.org/equity/regsho/daily/CNMSshvol20261211.txt` | 200 `text/plain` | 548 KB |
| `POST api.finra.org …/weeklySummary` | 200 unfiltered / 204 filtered / 400 csv | fields, delays, de minimis text |
| `api.nasdaq.com/api/quote/{SOFI,TSLA}/short-interest` | 200 | 24 cycles, 2026-11-30 latest |
| `api.nasdaq.com/api/quote/BRK.{A,-A,B}` | 200 | 0 rows for every form |
| `nyse.com/publicdocs/…/NYSE_Group_Consolidated_Short_Interest.xls` | 200 `application/vnd.ms-excel` | 19,968 B, no per-symbol rows |
| `nyse.com/publicdocs/…/Client_Specification_v1.7.pdf` | 200 `application/pdf` | layout verified from text |
| `marketdata.theocc.com/volume-query` (IBM, C then P) | 200 | per-exchange call/put quantities, 2026-12-11 |
| `marketdata.theocc.com/series-search` | 200 | contract OI + position limit |
| `marketdata.theocc.com/daily-open-interest` | 200 | market-wide only |
| `marketdata.theocc.com/onn-volume-download?reportFormat=percent` | 200 | 1.35 MB percentages; `raw`/`csv` invalid |
| `cboe.com/us/options/market_statistics/daily/` | 200 | payload with ratios, volume, OI by category |
| `cdn.cboe.com/resources/options/volume_and_call_put_ratios/totalpc.csv` | 200 | stale at 2019-10-04 |
| `cdn-api.cboe.com/api/global/delayed_quotes/options/AAPL.json` | 403 | Cloudflare |
| `data.sec.gov/api/xbrl/companyconcept/CIK0000320193/dei/EntityCommonStockSharesOutstanding.json` | 200 | dated share counts, quarterly |

## Sources

- FINRA, Short Interest Reporting: <https://www.finra.org/filing-reporting/regulatory-filing-systems/short-interest>
- FINRA, About Equity Short Interest: <https://www.finra.org/finra-data/browse-catalog/equity-short-interest>
- FINRA, Equity Short Interest Files: <https://www.finra.org/finra-data/browse-catalog/equity-short-interest/files>
- FINRA, Equity Short Interest Data Glossary: <https://www.finra.org/finra-data/browse-catalog/equity-short-interest/data/glossary>
- FINRA Data API: <https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest>
- FINRA OTC short interest archives: <https://otce.finra.org/otce/EquityShortInterest/staticArchives>
- FINRA Reg SHO daily short volume: <https://cdn.finra.org/equity/regsho/daily/CNMSshvol20261211.txt>
- FINRA Terms of Use: <https://www.finra.org/terms-of-use>
- FINRA OTC Transparency: <https://www.finra.org/filing-reporting/otc-transparency>
- FINRA OTC Transparency API spec: <https://www.finra.org/sites/default/files/OTC-Transparency-Data-File-Download-API-v04.pdf>
- FINRA OTC transparency downloads: <https://otctransparency.finra.org/otctransparency/AtsDownload>
- NYSE Group Short Interest (subscription): <https://www.nyse.com/market-data/reference/nyse-group-short-interest>
- NYSE Group Short Interest client spec v1.7: <https://www.nyse.com/publicdocs/nyse/data/NYSE_Group_Short_Interest_Client_Specification_v1.7.pdf>
- NYSE consolidated (aggregate) short interest: <https://www.nyse.com/publicdocs/nyse/data/NYSE_Group_Consolidated_Short_Interest.xls>
- NasdaqTrader short interest: <https://www.nasdaqtrader.com/Trader.aspx?id=ShortInterest>
- Nasdaq per-symbol short interest: <https://api.nasdaq.com/api/quote/AAPL/short-interest>
- OCC volume query: <https://marketdata.theocc.com/volume-query?reportDate=20261211&format=csv&volumeQueryType=O&symbolType=O&symbol=IBM&reportType=D&accountType=ALL&productKind=OSTK&porc=C>
- OCC series search: <https://marketdata.theocc.com/series-search?symbolType=U&symbol=IBM>
- OCC daily open interest: <https://marketdata.theocc.com/daily-open-interest?reportDate=12/11/2026&action=download&format=csv>
- OCC daily volume report page: <https://www.theocc.com/market-data/market-data-reports/volume-and-open-interest/daily-volume>
- CBOE daily market statistics: <https://www.cboe.com/us/options/market_statistics/daily/>
- CBOE total put/call ratio CSV: <https://cdn.cboe.com/resources/options/volume_and_call_put_ratios/totalpc.csv>
- SEC shares outstanding: <https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/dei/EntityCommonStockSharesOutstanding.json>
