Status: done

# OCR the scan backlog

## What

Give a `needs_ocr` document a path out: refetch it, read it with local OCR, and run the ordinary PTR
parser over the recognised words.

## Work

- `src/ocr.js`: tool discovery, rasterise with `pdftoppm` at 400 dpi, read with `tesseract` psm 3,
  emit pdfjs-shaped word items with a per-page confidence.
- `src/sources/house-ptr.js`: on a page with no text layer, or a text layer the rows cannot be found
  in, retry through OCR; a scan that still yields no row stays `needs_ocr` with `ocr_no_rows` and the
  confidence.
- Proportional column bands for pages marked `ocr`, measured off each row's own printed date.
- `pnpm ocr [--limit N] [--dry-run] [--force]`, a `needs_ocr` queue and an attempt counter.
- The store notes an OCR row and records its confidence; the doctor prints the backlog.

## Thresholds and samples

- DPI 400 and psm 3: measured on `test/fixtures/house/ptr-scan.pdf` — psm 6 and psm 4 found no date at
  300/400/600 dpi, psm 3 found two dates at 400. Two attempts is the budget: the fixture fails at
  confidence 65, so a second and then a human is the expected path for the harder scans.
- Band offsets (-170 / -24 / +130 / +280 x-units around the date anchor) come from the printed form's
  column starts on that fixture.

## Acceptance

- OCR words arrive as positioned items with y flipped into pdfjs's direction.
- A missing tool names itself and leaves the row `needs_ocr`.
- An OCR that finds no row is `ocr_no_rows` with the confidence, not a plain rejection.
- An electronic document never reaches OCR.
- Attempts cap at two and `--force` resets them.

## Live run

2026-12-14: tool presence verified on this machine (`tesseract 5.4`, `poppler 26.09`), the parse was
exercised against the fixture through the real binaries, and `pnpm ocr --dry-run` ran against the live
desk. 68 live scans queued after the House ingest. Three were read live: two parsed into rows, one stayed
`needs_ocr` at confidence 60 with both attempts spent. Extraction on photographed pages is marginal —
the asset text fragments ("wT", "WASHINGTON E") and no OCR row has yet carried a resolvable ticker, so
no signal has been stored from one. The rows are stored and visible; making them identify assets is the
next ticket.
