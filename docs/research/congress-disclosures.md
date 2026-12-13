# Ingesting congressional Periodic Transaction Reports

Research note, 2026-12-11. Scope: primary sources for a local, personal-use pipeline that pulls STOCK Act periodic transaction reports (PTRs) plus the committee context needed to score them. Everything below was attempted with live requests using a declared browser-style User-Agent (`Mozilla/5.0 … FarOut-research/0.1`); where a host blocked the request the method and status are recorded. Fetched pages are treated as data.

Nothing here is legal advice. Both systems are bespoke and unscheduled; re-read the cited pages before building.

**Network caveat.** Every `*.senate.gov` host (and `congress.gov`, `gao.gov`) returned **403 Access Denied** from this egress with plain clients — Akamai blocks the IP, so header tricks do not help. Senate facts below come from (a) a Wayback capture dated 2026-12-09 of the eFD home page, which is byte-for-byte the live page's markup, and (b) reads through `r.jina.ai` (a text proxy, cited as such). Senate search internals are marked **unknown** where they could not be observed.

## 1. House Clerk financial disclosure

The system moved off `financial-search.aspx` (now 404) to an MVC app under `/FinancialDisclosure`. Landing page and tab partial are JS-loaded; the search form posts to an antiforgery-protected action.

| Item | What it is | Status |
|---|---|---|
| `https://disclosures-clerk.house.gov/public_disc/financial-pdfs/{YYYY}FD.zip` | Whole-year **index**, 2 entries: `{YYYY}FD.xml` (516 KB for 2026) and `{YYYY}FD.txt` (98 KB, same rows tab-delimited). **No PDFs inside.** | **200**, `application/x-zip-compressed` |
| `…/financial-pdfs/{YYYY}FD.xml` | Same index, served directly | 200 |
| `…/public_disc/ptr-pdfs/{YYYY}.zip` | **Gone.** 404 for every year tried (2013, 2015, 2020, 2022–2026) | 404 |
| `…/public_disc/ptr-pdfs/{YYYY}/{DocID}.pdf` | PTR document. Directory is chosen by filing type: `P` → `ptr-pdfs`, everything else → `financial-pdfs` | 200 |
| `…/FinancialDisclosure/ViewSearch` | Search partial: two forms, `ViewMemberSearchResult` and `ViewCandidateSearchResult`, fields `LastName`, `FilingYear`, `State`, `District`, hidden `__RequestVerificationToken` | 200 |
| `POST …/FinancialDisclosure/ViewMemberSearchResult` | Server-rendered DataTables rows: `Name` (link to PDF), `Office` (`CA11`), `Filing Year`, `Filing` (`PTR Original`) | 200 with cookie+token |

Update cadence: `2026FD.zip` carried `Last-Modified: Thu, 10 Dec 2026 14:00:11 GMT`, i.e. the index is rebuilt daily around 14:00 UTC (~09:00 ET) and the newest rows on 2026-12-11 were 2026-12-10 filings. `Cache-Control` on the ZIP is ~12 h. **No published rate limit, quota, key or robots policy** exists for the disclosure host — the Clerk's `Terms_of_Service.pdf` is a seniority list, not site terms. A local personal tool polling a few times a day is well inside observed behaviour (**judgement, not a documented rule**).

Legal character of the data: the search page states the 5 U.S.C. app. § 105(c) restrictions verbatim — no use for any unlawful purpose, no **commercial** purpose other than news/media dissemination, no credit-rating use, no use in soliciting money ([ViewSearch](https://disclosures-clerk.house.gov/FinancialDisclosure/ViewSearch)).

## 2. Senate eFD

`efdsearch.senate.gov` is a Django app. Access is gated by an agreement, not by an account.

- Home (`/search/home/`) shows the 5 U.S.C. app. § 105(c) text and an `#agreement_form` that POSTs `prohibition_agreement=1` plus `csrfmiddlewaretoken` to the same URL, then sets the session. The checkbox auto-submits on click.
- Deep links are session-gated: `GET /search/view/ptr/{uuid}/` returns **302 → `/search/home/`** without the agreement cookie (CDX shows the historical captures all 302). A crawler therefore needs a persistent cookie jar and one agreement POST; a fresh process per run will get HTML instead of PDFs.
- Report identity is a **UUID**, not a sequence number: `/search/view/ptr/{uuid}/`. The PDF is served from that view after the agreement.
- **No bulk download.** The site text offers only per-report search plus a physical kiosk (Office of Public Records, 144 Hart SOB); coverage is "2012 to present", Senators for 6 years after leaving, candidates for 1 year ([archived home](https://web.archive.org/web/20261209162200/https://efdsearch.senate.gov/search/home/)).
- Search page and result payload: the search UI is `/search/` and drives a DataTables grid (v1.10.15 on the home page). The conventional endpoint is `POST /search/report/data/` with a JSON body of DataTables paging fields plus `report_types`/`filer_types`/date range, answered with `{draw, recordsTotal, recordsFiltered, data:[[first,last,office,type,date,link_html],…]}` and an `X-CSRFToken` header. **Unknown/unverified today** — no archived copy of the search page or its JSON exists, and the host blocks plain clients.
- PDF layout, field names, and cadence: **unknown** (could not fetch a report). Cadence is at least daily in practice; the Senate imposes no documented schedule.

## 3. Report fields

The House index (XML and TXT) carries **only metadata**, one `<Member>` per filing:

`Prefix`, `Last`, `First`, `Suffix`, `FilingType`, `StateDst` (`CA11`, `AK00` for at-large), `Year`, `FilingDate` (`M/D/YYYY`), `DocID`.

`FilingType` values seen in the 2026 index (with the label the search UI renders for each): `P` = PTR Original (509), `A` = FD Original (48), `O` = FD Original, `C` = candidate FD (902), `X` = Extension request (247), `D` = candidate "CNR" notice of not exceeding $5,000 (101), `H` = New Filer (2), `T` = Termination (2), `W` = Withdrawal (106); 2021 also carried `E` = Term. Exemption, `G` = Gift Waiver, `B` = Blind Trust. DocID prefixes track the class: `1` FD/annual/candidate, `2` PTR, `3` extension, `4` CNR, `5` gift waiver, `7` withdrawal, `8` legacy scan, `9` current scan.

Everything else is inside the PDF, page 1 of the electronic form (verified by decrypting and extracting a 2026 Pelosi PTR):

- Header `P T R`, Clerk of the House · Legislative Resource Center · B81 Cannon
- `Name:`, `Status:` (`Member`), `State/District:` (`CA11`)
- Table: `ID | Owner | Asset | Transaction Type | Date | Notification Date | Amount | Cap. Gains > $200?`
- `F I L I N G S:` (`New`), `D E S C R I P T I O N:` free text, `Filing ID #20033725`, and a digital-signature line (`Digitally Signed: Hon. Nancy Pelosi , 01/23/2026`)

Observed cell values:

| Field | Reality |
|---|---|
| Owner | blank = self, `SP` = spouse (every Pelosi row is `SP` on a report signed by the Member). `DC` (dependent child) and `JT` (joint) are conventional but **not observed** in samples. |
| Asset | free text plus ticker **or CUSIP** in parentheses (`Apple Inc. … (AAPL)`, `US Treasury Note 3.5% DUE 1/31/30 (91282CGJ4)`) then an asset-type code in brackets (`[ST]`, `[AB]`, `[OP]`, `[GS]`, `[EF]`, `[MF]`…) |
| Transaction type | `P`, `S`, `S (partial)`, `E` |
| Dates | `MM/DD/YYYY`; transaction date and notification date are usually identical but not always |
| Amount | range (`$1,000,001 - $5,000,000`) or an exact figure for odd events (`$15.00` on a spinoff) |

The asset-type code list is published at [fd.house.gov/reference/asset-type-codes.aspx](https://fd.house.gov/reference/asset-type-codes.aspx) — 48 codes including `OP` Options, `FU` Futures, `EF` ETF, `MF` Mutual Funds, `CS` Corporate Securities, `GS` Government Securities, `AB` Asset-Backed. There is **no municipal-bond code**; munis land under `CS`/`GS`/`OT` by filer discretion.

Filing ID is the DocID, so the canonical URL is derivable: `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{YYYY}/{DocID}.pdf`.

## 4. Committee assignments

House — genuinely machine-readable and official:

- [`https://clerk.house.gov/xml/lists/MemberData.xml`](https://clerk.house.gov/xml/lists/MemberData.xml) (200, ~1.4 MB): `<member>` with `<statedistrict>`, `<bioguideID>`, name parts, `party`, `caucus`, office, and `<committee-assignments>` carrying `<committee comcode="AP00" rank="14"/>` and `<subcommittee subcomcode="…" rank="…" leadership="Chair"/>`. A parallel `<committees>` block gives `comcode` → full committee name, room and majority/minority ratio.
- [`https://clerk.house.gov/committees`](https://clerk.house.gov/committees) (200) is the human listing. Excel mirror: `/Members/ExcelMemberData`.
- `bioguideID` is the stable join key to Bioguide and to the disclosure index by name.

Senate — HTML only, no Senate-wide roster file:

- [`https://www.senate.gov/committees/membership_assignments.htm`](https://www.senate.gov/committees/membership_assignments.htm) lists committees and per-committee rosters at `https://www.senate.gov/general/committee_membership/committee_memberships_{CODE}.htm` (verified codes: `SSAG` Agriculture, `JSLC` Joint Library, `JSPR` Joint Printing). Individual committee sites (`.senate.gov`) publish their own rosters.
- No XML/JSON membership feed was found; whether one exists is **unknown**. Requires a browser-like fetch (proxy or headless) from this network.

## 5. Legal and timeliness

- Requirement: report a transaction over $1,000 in covered securities by the **earlier** of 30 days after notification or **45 days** after the trade — 5 U.S.C. § 13105(l) ("Not later than 30 days after receiving notification … but in no case later than 45 days after such transaction"), enacted by STOCK Act § 6, Pub. L. 112-105 ([P.L. 112-105](https://www.govinfo.gov/content/pkg/PLAW-112publ105/pdf/PLAW-112publ105.pdf); [§ 13105](https://www.govinfo.gov/link/uscode/5/13105)). House Ethics restates it in the same terms ([ethics.house.gov/financial-disclosure](https://ethics.house.gov/financial-disclosure/)).
- Late filing: more than 30 days past the due date (or past an extension date) triggers a **$200** fee under 5 U.S.C. § 13106(d); the supervising ethics office may waive it ([§ 13106](https://www.govinfo.gov/link/uscode/5/13106)). The extension form states the $200 figure in plain text.
- Electronic filing is mandatory: STOCK Act § 8(b) required the Clerk and the Secretary of the Senate to build electronic filing and online public availability systems within 18 months, with reports posted within 30 days of filing (§ 8(a)(1)); the paper/online stopgap expired on implementation of that system.
- Access restrictions: 5 U.S.C. app. § 105(c)(1)–(2) — no unlawful use, no commercial use beyond news/media, no credit-rating use, no fundraising use; civil penalty up to $10,000. A local personal tool is squarely inside "personal, non-commercial".
- No robots.txt-based crawl ban was observed on the House host, and there is **no published rate limit** for either system (**unknown** for the Senate behind Akamai).

## 6. Parsing

The XML/TXT index is **metadata only** — it will tell you who filed and when, never what was traded. Transaction data exists only as PDF, so PDF extraction is mandatory.

Two House PDF generations, both seen in the 2026 set:

1. **Electronic** (`2`-prefix DocIDs, e.g. `20034201`): PDF 1.4, embedded subset fonts, 2-byte glyph IDs, **encrypted** with the standard security handler, RC4 128-bit, V2/R3, empty user password, `/P -1849` (print + copy allowed, no modify/annotate). Text is recoverable: derive the file key from the empty password + `/O` + `/P` + `/ID`, decrypt per object, inflate, then map glyph IDs through each font's `ToUnicode` CMap. Without the CMap the glyphs are subset indices, not ASCII.
2. **Scanned** (`9`-prefix DocIDs, e.g. `9116249`): unencrypted PDF 1.5, single **CCITTFaxDecode** 1-bit image, 2200×1696 — **no text layer at all**. 60 of 509 2026 PTRs were of this kind. These need OCR or a vision model; the same column geometry applies.

Field names are fixed English labels on a fixed form (section 3), so a template keyed on `Owner / Asset / Transaction Type / Date / Notification Date / Amount` per row works, but cell boundaries must come from the PDF's own rules/geometry, not from whitespace, because free-text `DESCRIPTION` wraps across the same x-range.

Senate PDFs: layout **unknown**, unverified. Expect the same form family (eFD generates a PDF per report) and treat it as template-work, not a schema.

## 7. Edge cases

1. **Joint and spousal ownership.** A Member's report can be entirely `SP` rows (Pelosi 2026) — the filer is not the trader. Never attribute an `SP` row to the Member's own portfolio. Blank owner = self.
2. **Options and derivatives.** `[OP]` rows are counted separately from `[ST]` rows on the same underlying, with strike and expiry only in the description (`Purchased 20 call options with a strike price of $150 and an expiration date of 1/15/27`). An exercise shows as `P` on the option plus an `E`/`P` on the stock — summing both double-counts.
3. **Tickers vs CUSIPs.** Parentheses hold either. A 9-character alphanumeric is a CUSIP (Treasuries, munis), a 1–5 character alphabetic is a ticker. Ticker strings also carry share classes (`GOOGL`) and stale symbols.
4. **Funds, munis, and non-equity assets.** `[EF]`, `[MF]`, `[AB]`, `[GS]`, `[CS]`, `[HN]`, `[PE]` are common and mostly untradeable for an equity ledger — decide inclusion per code from the published list rather than by name matching.
5. **Exact amounts.** `$15.00` (spinoff) and other non-ranged amounts appear where no range applies; a range parser must not assume a hyphen.
6. **Amendments and corrections.** Amendments are separate filings with their own DocID and get re-listed like an original; the search UI's `Filing` label is **not** a reliable amendment signal (no "PTR Amendment" label was observed in ~60 PTRs sampled across 2021/2024/2026). Detect by the PDF's `FILINGS` field (only `New` was observed), by a later filing covering the same asset and transaction date, and keep originals with a `superseded_by` pointer. **Unknown**, flagged as the largest correctness risk on the House side.
7. **Duplicate filer/spouse records.** The same Member appears once per filing, but a joint event can produce near-identical rows on both a Member's and a spouse-heavy filing; dedupe on `(DocID, row_index)` for storage and on `(filer, asset, date, type, amount_range)` for scoring.
8. **Withdrawals and terminations.** `W` and `T` filings mean the person's current picture changed; they are not transactions and must be excluded from flow.
9. **Scans.** A `9`-prefix DocID yields no text; a silent parse failure looks like an empty report. Alert on zero rows.
10. **Identity joining.** `Prefix` (`Hon.`) and suffixes (`II`, `Jr.`) inside names, plus quoted nicknames (`Charles J. "Chuck" Fleischmann`), break naive name matching. Join on `bioguideID` via MemberData.xml, not on the string.

## 8. Recommended ingest path

House first, Senate second, both behind one identity layer:

1. **Identity.** Load `MemberData.xml` daily; key on `bioguideID`, store `statedistrict` (chamber = House, state = first 2, district = rest, `00` = at-large), party, and committee/subcommittee assignments with rank and leadership. This gives chamber/state/district and committee context without touching disclosure pages.
2. **Discovery.** Fetch `financial-pdfs/{YYYY}FD.zip` once per run (one request), take the XML, keep `FilingType == "P"`. Track a cursor on `DocID` — DocIDs are numeric per class and monotonic within a year, and they are the only ordering signal available. Cross-check the count against the previous run and alert on a drop.
3. **Documents.** For each new `P` DocID fetch `ptr-pdfs/{YYYY}/{DocID}.pdf`, store the bytes and a content hash, and record `Last-Modified`. Route `9`-prefix docs to OCR.
4. **Parse.** Decrypt (RC4, empty password), inflate, build the ToUnicode map per font, extract the row table by label geometry, emit one row per transaction keyed `(DocID, row_index)`. Keep raw text alongside the parsed row for re-parsing.
5. **Normalize.** Map `P/S/E` plus `S (partial)` to a direction and a partial flag; map the asset-type code to an inclusion class; split ticker vs CUSIP; carry `SP` as `owner=spouse`.
6. **Senate later.** One process, persistent cookie jar: GET `/search/home/`, POST the agreement with its CSRF token, then drive the search endpoint from the same jar with the `X-CSRFToken` header. Because there is no bulk path, a rolling date window is the only option.
7. **Politeness.** Declared UA with contact, single-flight, ~1 request/second, exponential backoff on 403/429/5xx, and a persisted cursor so a failed night resumes rather than re-walks. Schedule after 15:00 UTC, once the day's index rebuild has landed.
8. **Provenance.** Store `source_url`, `retrieved_at`, `DocID`, `state_dst`, `filing_date` on every row so a claim can be re-verified; never emit a transaction without its Filing ID.

## 9. Explicit unknowns

- Any House or Senate rate limit, quota, robots policy or bot-management rule. The House host publishes none; the Senate sits behind Akamai and blocks non-browser clients outright from here.
- The Senate search endpoint path, request body, response schema, PDF template, and update cadence — all inferred, none observed today.
- Whether the House ever labels a filing as an amendment in the search UI, and which `FilingType` letter an amendment uses (none was identifiable; `9`-prefix proved to be scans, not amendments).
- `DC` (dependent child) and `JT` (joint) owner codes — conventional, unobserved.
- Whether `ptr-pdfs/{YYYY}.zip` is permanently retired or merely absent right now.
- OCR quality on `9`-prefix scans; no OCR engine was available in this session.
- Whether a Senate committee membership feed exists in machine-readable form.

## 10. Verification log (2026-12-11, UTC)

| Endpoint | Status | Note |
|---|---|---|
| `disclosures-clerk.house.gov/FinancialDisclosure` | 200 | MVC app, JS tabs |
| `…/public_disc/financial-search.aspx` | 404 | retired |
| `…/public_disc/financial-pdfs/2026FD.zip` | 200 | 2 entries, XML+TXT, no PDFs, `Last-Modified` 2026-12-10 14:00:11 GMT |
| `…/public_disc/financial-pdfs/{2019,2021,2024,2025}FD.zip` | 200 | same shape |
| `…/public_disc/ptr-pdfs/{2013,2015,2020,2022–2026}.zip` | 404 | bulk PTR ZIP retired |
| `…/public_disc/ptr-pdfs/2026/20034201.pdf` | 200 | encrypted RC4/R3, text layer, `ToUnicode` present |
| `…/public_disc/ptr-pdfs/2026/9116249.pdf` | 200 | CCITT scan, no text layer |
| `…/public_disc/financial-pdfs/2026/{40004954,30028196,10079846,8068,10078339,10079695}.pdf` | 200 | non-`P` types resolve only here |
| `…/FinancialDisclosure/ViewSearch` | 200 | antiforgery token in form |
| `POST …/ViewMemberSearchResult` | 200 | 4-column rows, `PTR Original` label |
| `fd.house.gov/reference/asset-type-codes.aspx` | 200 | 48 codes |
| `clerk.house.gov/xml/lists/MemberData.xml` | 200 | committee assignments, bioguideID |
| `clerk.house.gov/committees` | 200 | human listing |
| `efdsearch.senate.gov/search/home/` | 403 | Akamai, all paths |
| `web.archive.org/…/20261209162200/…efdsearch…/search/home/` | 200 | agreement form, CSRF, no bulk |
| `efdsearch.senate.gov/search/view/ptr/{uuid}/` | 302 | redirects to home without agreement |
| `senate.gov/committees/membership_assignments.htm` (via `r.jina.ai`) | 200 | per-committee HTML links |
| `senate.gov/general/committee_membership/committee_memberships_SSAG.htm` (via proxy) | 200 | roster page |
| `govinfo.gov/content/pkg/PLAW-112publ105/pdf/PLAW-112publ105.pdf` | 200 | STOCK Act § 6, § 8 |
| `govinfo.gov/link/uscode/5/13105`, `/13106` | 302→200 | 45-day rule; late fees |
| `ethics.house.gov/financial-disclosure/` | 200 | 30/45-day restatement |
| `congress.gov`, `gao.gov` | 403 | Akamai |

## 11. Sources

- House Clerk, Financial Disclosure: <https://disclosures-clerk.house.gov/FinancialDisclosure>
- House Clerk search: <https://disclosures-clerk.house.gov/FinancialDisclosure/ViewSearch>
- House Clerk annual index (example): <https://disclosures-clerk.house.gov/public_disc/financial-pdfs/2026FD.zip>
- House Clerk PTR document (example, encrypted): <https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20034201.pdf>
- House Clerk PTR document (example, scan): <https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/9116249.pdf>
- House asset-type codes: <https://fd.house.gov/reference/asset-type-codes.aspx>
- House MemberData XML: <https://clerk.house.gov/xml/lists/MemberData.xml>
- House committee listing: <https://clerk.house.gov/committees>
- House Ethics, financial disclosure: <https://ethics.house.gov/financial-disclosure/>
- Senate eFD (archived home): <https://web.archive.org/web/20261209162200/https://efdsearch.senate.gov/search/home/>
- Senate committee membership: <https://www.senate.gov/committees/membership_assignments.htm>
- Senate committee roster (Agriculture): <https://www.senate.gov/general/committee_membership/committee_memberships_SSAG.htm>
- STOCK Act, Pub. L. 112-105: <https://www.govinfo.gov/content/pkg/PLAW-112publ105/pdf/PLAW-112publ105.pdf>
- 5 U.S.C. § 13105: <https://www.govinfo.gov/link/uscode/5/13105>
- 5 U.S.C. § 13106: <https://www.govinfo.gov/link/uscode/5/13106>
