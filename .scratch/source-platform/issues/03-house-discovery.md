# 03: House index discovery

**What to build:** One daily fetch of the House financial-disclosure index for the current year, filtered to `P` originals for current members and unseen DocIDs. A per-source cursor, a dry-run list, and fail-closed behaviour on a bad index.

**Blocked by:** 02

**Status:** resolved

- [x] One index request per run, paced and attributed with the contact User-Agent.
- [x] Only `P` rows for current members and DocIDs past the cursor become candidates.
- [x] A dry run reports candidate counts and fetches no PDF.
- [x] An empty, truncated or malformed index fails without advancing the cursor.
- [x] Candidates carry DocID, filer name/state, filing date and year as external identity.

## Comments

- `src/sources/house-ptr.js` is the adapter: `house-ptr`, lens `insiders`, disclosure lag,
  provenance floor 0.75, reliability discount 0.35, expected move 0.04, `pdf` document kind, and the
  `committee_fit` eligibility rule registered at import. It is registered in `src/sources/index.js`.
- Discovery is one GET of `financial-pdfs/{YYYY}FD.zip`, read through `src/zip.js`; the XML rows are
  filtered to `P`, sitting members and DocIDs past the cursor, and returned in the contract plan
  shape. The member list is `MemberData.xml` (`src/members.js`) kept as minimal `members` rows and
  refreshed at most daily. DocIDs are monotonic only within a class prefix, so the cursor subject is
  `{year}-{class}` (`2026-2`, `2026-9`) — a scan class can never hide an electronic filing.
- `src/house.js` holds the domain: index and member-list parsing, the paced contact-UA transport and
  the `ptr-pdfs/{YYYY}/{DocID}.pdf` URL. `runDaily`/`runBackfill` take a `transports` map so a source
  brings its own transport without a job branch; `pnpm ingest` and `pnpm filings:retry` wire both.
- The inbox is keyed `(source_id, accession)`, `cik` is nullable and a row stores the source's own
  cursor `subject`. Retry reads source and subject from the row, so a CIK-less source retries and
  records a deletion like EDGAR does. An older inbox is rebuilt on open with every row kept.
- Fail closed: empty, truncated or malformed index, a missing XML entry, a bad archive and a failed
  request all fail the discovery stage with no cursor move and no PDF fetch. A dry run performs the
  index request only, lists candidates and advances nothing.
- `test/house-discovery.test.js` (12 tests) and `test/inbox-source-key.test.js` (5 tests) cover the
  above; the Form 4 job suites now name their own source. `pnpm check` (406 tests) and `pnpm smoke`
  are green.
- Merge risks for 04/05: a fetched PTR is stored as a `parse_pending` rejection (raw PDF retained),
  so 04 should either implement the parser and reopen those rows with `pnpm filings:retry`, or make
  `parse_pending` refetchable. Stored `member`/`filer` fields are unverified strings; 05 must do the
  exact identity match and must not trust them. Delegate state codes (`AQ00` vs `AS00`) and filer
  nicknames can drop a candidate at the member filter — 05's index should be the authority.
