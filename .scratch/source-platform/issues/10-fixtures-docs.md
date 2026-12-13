# 10: Fixtures, health and docs

**What to build:** One realistic House filing fixture per state plus encrypted, scan, ambiguous, late and non-fit cases; per-source ingest health; API and runbook documentation for adding a source.

**Blocked by:** 07

**Status:** resolved

- [x] Fixtures cover every parser state and every eligibility branch, all offline.
- [x] Source health separates EDGAR and House failures in status and the desk.
- [x] A House outage degrades only the House stage.
- [x] Docs cover the source contract, descriptor fields and the House access policy.
- [x] The full suite and UI probe stay green.

## Comments

- `test/fixtures/house/cases.js` is one synthesized case per parser state and eligibility branch
  (buy, sell, band-unknown, late, non-fit, spouse, amended, encrypted, scan, ambiguous, malformed),
  each with its own price bar and a README index. `test/house-fixtures.test.js` drives them all
  offline, so the parser's whole state machine is covered without a network call.
- `runDaily` records one `source:<id>` stage per source with its own status, counts, `needs_ocr` and
  error. A source discovery failure fails only that stage; the run is `partial` while another source
  is healthy and `failed` only when every source is out. `ingest-status.sources[]` and the desk strip
  surface the failing source, and `test/source-health.test.js` pins the separation.
- `docs/SOURCES.md` is the normative contract: module shape (including the optional pre-store `price`
  hook), descriptor validation, eligibility rules, cursor and raw-byte rules, health, the House
  access policy under 5 U.S.C. app. § 105(c), and the two agreed test seams. `docs/API.md`,
  `docs/DATA.md`, `docs/ARCHITECTURE.md`, ADR-0009 and the runbook were corrected to match; the
  runbook gains a House-outage chapter that keeps the calibration backfill as the fallback.
- ADR-0009 records the one pinned `pdfjs-dist` behind `src/document-text.js`; ADR-0001's package
  clause is marked superseded. Docs reconcile to ticket 09's price hook and calibration boundary: a
  completed backfill's unpriced rows stay unpriced, and only a backfill retry prices them.
