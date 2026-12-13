# 04: House PDF text and parser

**What to build:** Fetch the per-DocID PDF, decrypt the electronic ones, extract text behind one document-text seam, and parse transaction rows. Scans reject as `needs_ocr`; malformed PDFs reject with a reason; amendments supersede their original via the FILINGS field.

**Blocked by:** 03

**Status:** resolved

- [x] An encrypted empty-password fixture decrypts and yields rows with asset, type, date, band and owner.
- [x] A scan without a text layer rejects as `needs_ocr` in the inbox.
- [x] A malformed PDF and a missing PDF reject typed; neither crashes the run.
- [x] Rows key on accession and row index; a rerun stores nothing twice.
- [x] An amendment detected from FILINGS supersedes the original rows and never sums.
- [x] Raw PDFs are written with a content hash and retained.

## Comments

- `pdfjs-dist@5.4.624` is the one new dependency, pinned exact. It is the legacy build
  (`pdfjs-dist/legacy/build/pdf.mjs`), opened with the empty password the Clerk's electronic forms
  need and used for text extraction only. 5.4.624 is the newest line whose `engines` still matches
  this repo's declared `node >=22.5` (6.x wants 22.13).
- `src/document-text.js` is the seam: bytes and a password in, positioned text items out, or a typed
  `DocumentTextError` (`encrypted_pdf`, `malformed_pdf`, `empty_document`). No parser imports pdfjs.
- `src/house-ptr.js` parses the printed form by its own geometry: column bands come from the header's
  x starts, each date cell anchors a row, and the per-row `FILINGS`/`SOURCE OF`/`DESCRIPTION` labels
  close the cell block so wrapped descriptions never contaminate an asset. Rows carry asset, ticker or
  CUSIP, asset type, transaction type (partial flagged), ISO trade/notification dates, raw owner code
  and relationship, amount text, band low/high (exact printed amounts override the band), row index,
  `DocID|rowIndex` external id and accession. `FILINGS: Amended` sets `amended`.
- `house-ptr.parse` awaits the seam, then a scan (no items) is typed `needs_ocr`, an electronic report
  with a header but no rows is `no_rows`, and encrypted/malformed bytes reject `encrypted_pdf` /
  `malformed_pdf`. `intakeCandidate` now awaits a source parser so an async seam is legal. A 404 is
  still the seam's tolerated `deleted` outcome, stored and never a crash.
- `house-ptr.store` writes the inbox row and one signal per ticker-bearing row with `source_id`,
  `provenance_floor`, `relationship`, `amount_low/high`, `committee_fit = 0` placeholder and strength
  1 placeholder until 06. Ticker-less rows stay in the parsed document and a warning note. The raw PDF
  and its SHA-256 are written by intake before store.
- An amendment matches its original on filer + overlapping `(asset, trade date, direction)` (House
  PDFs carry no original Filing ID), supersedes the chain head only and points every older row at the
  newest accession, so a second amendment extends a single acyclic chain and active rows never sum.
  Candidate lookup, signal updates and inbox restore are source-scoped; `restoreAccession`,
  `supersedeAccession` and `markAccessionDeleted` gained a source filter on the signal update, and
  retry reads the row's source before reopening it.
- Schema: signals gain `asset`, `relationship`, `committee_fit` (0/1), `amount_low`, `amount_high` in
  both `schema.sql` and the migration; the amendment lookup index is added after migration.
- Fixtures: `test/fixtures/house/ptr-normal.pdf` (self sale), `ptr-derivatives.pdf` (Pelosi, spouse,
  options and exercise), `ptr-amendment.pdf` + `ptr-amendment-original.pdf` (Rouzer, real `Amended`),
  `ptr-scan.pdf` (no text layer), plus derived `ptr-encrypted.pdf` and `ptr-malformed.pdf`. Provenance
  and hashes are in `test/fixtures/house/README.md`. All 22 new tests run offline through the seam, the
  store and the job.
- `pnpm check` (429 tests) and `pnpm smoke` are green.

## Risks for 05/06

- Identity here is the discovery index member, or an exact member-list match on the PDF header for a
  retry. `bioguide:` actor ids and `Representative` roles are provisional; 05 owns ambiguous/unmatched
  queueing and must not trust the discovery `member`/`filer` strings.
- Amendment matching is content-overlap, not a Filing ID. A corrected amount still matches on
  asset/date/direction, but a wholly rewritten row (asset or date changed) will not and the amendment
  then stores beside its original. A manually malformed `FILINGS` value would also miss.
- Strength 1, `committee_fit = 0`, price 0 and crowding at the `AIX2.crowdingBase` are placeholders.
  06 must derive the band-midpoint strength, the fit and the timeliness/`late_disclosure` kind.
- Only rows whose asset resolves to a ticker become signals; CUSIP-only rows (Treasuries, munis) are
  parsed but skipped, so 06/09 must decide the inclusion class rather than expect every row.
- `pdfjs-dist` text output is glyph-mapped but not stable across versions; fixtures are pinned, and a
  version bump must re-run the parser suite.

