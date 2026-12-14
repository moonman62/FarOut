Status: ready-for-agent
Blocked by: none

# Asset identity from OCR text

## What

An OCR row is stored and visible but carries no ticker, because the asset cell reads as fragments
(`"wT"`, `"WASHINGTON E"`). Without an identity it cannot become a signal, so 66 scans remain partly
useless even after they parse.

## Scope

- Join fragmented asset lines before identity, and match the joined text against stored tickers and
  issuer names before falling back to `assetIdentity`.
- An asset that matches nothing keeps the row, names `unresolved_asset` in the warnings, and never
  invents a ticker.
- A confidence under `OCR_LOW_CONFIDENCE` (define from the live sample: the observed pages run 60–68)
  marks the row as low confidence in the note and keeps it out of an alert until reviewed.

## Out of scope

- Re-running the history. `pnpm ocr --limit` is the operator path.
- Any change to the electronic path; a text-layer page keeps its current parsing.

## Acceptance

- A joined asset resolves a real ticker from the live scan set and the row yields a signal.
- A garbage asset stores with `unresolved_asset` and no ticker.
- A low-confidence page is marked and does not alert.
- No electronic test changes behaviour.
