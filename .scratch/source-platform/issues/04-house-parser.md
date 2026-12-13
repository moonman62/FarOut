# 04: House PDF text and parser

**What to build:** Fetch the per-DocID PDF, decrypt the electronic ones, extract text behind one document-text seam, and parse transaction rows. Scans reject as `needs_ocr`; malformed PDFs reject with a reason; amendments supersede their original via the FILINGS field.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] An encrypted empty-password fixture decrypts and yields rows with asset, type, date, band and owner.
- [ ] A scan without a text layer rejects as `needs_ocr` in the inbox.
- [ ] A malformed PDF and a missing PDF reject typed; neither crashes the run.
- [ ] Rows key on accession and row index; a rerun stores nothing twice.
- [ ] An amendment detected from FILINGS supersedes the original rows and never sums.
- [ ] Raw PDFs are written with a content hash and retained.
