# ADR 0015 — local OCR for scans, and the provenance it costs

Status: accepted (2026-12-14)

## Context

Around 58 House PTRs have no text layer. They are stored, visible and permanently silent: `needs_ocr`
is a terminal state with no path out. A scanned PTR still carries the same printed form, so the
information is there and only the reading is missing.

## Decision

Two optional CLI tools, `tesseract` and `pdftoppm`, installed with winget. `pnpm ocr` refetches
`needs_ocr` rows through the ordinary seam and reads them with `src/ocr.js`, which returns words with
boxes in the shape pdfjs produces, so the existing parser does the reading. Two attempts is the budget;
a third try needs `--force`.

The scanner is optional at runtime. Without the tools a scan stays `needs_ocr` with the missing tool
named, and nothing else in the desk changes.

## Considered options

- **A hosted vision model.** Better on degraded scans, but adds a key, a per-page cost and a network
  dependency to a desk that otherwise needs no account. Revisit if local OCR proves too weak.
- **Manual transcription through a form.** Slow but exact for 58 documents; it remains the fallback for
  the ones OCR fails twice.
- **Nothing, and drop the scans.** Loses the widest late-disclosure rows, which are exactly the ones the
  retro flagged as worth reading.

## Consequences

An OCR-parsed row is second-hand text. Until now every row came from a text layer the filer printed; an
OCR row can be misread, so a page's mean confidence is recorded and a low one is visible. The fixture that drives the scan path reads at confidence 65 and yields no row, which is honest about
local quality on a synthetic scan; real ones are the test.

The parser gained a proportional-band fallback for pages marked `ocr`: a scan has no reliable header
line, so column bands are measured from each row's own printed date instead.
