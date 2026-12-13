Status: done
Blocked by: 01

# Registrar stock source

## What

A `comex-registrar` source that fetches the daily warehouse stock report, stores it as raw bytes, and writes the registered-stock series.

## Work

- Module in `src/sources/comex-registrar.js` behind the contract: descriptor per the spec, `document.kind` per the report's real format (see the access probe note in `spec.md`), `discover` walking report dates for the three metals, `fetch`, `parse`, `store`, `documentUrl`, `actorKey() => null`.
- The cursor subject is the metal root and `external_id` is `root|day`; discovery skips a root whose cursor already names today's target, so a rerun costs no request.
- Parse yields one row per metal with registered and withdrawn lots, and fails loudly on an unknown metal rather than half-storing.
- `store` writes `registered_stock(ticker, d, registered, withdrawn)` plus an inbox row with the mapped and unmapped metals in the note.
- Series table added to `src/schema.sql` with its primary key.
- A day that parses to zero metals throws and holds the cursor.

## Acceptance

- A captured real report parses to three metal rows with plausible lot counts.
- Re-running the same day makes no second fetch.
- An unknown metal appears in the inbox note and does not abort the other metals.
- A truncated document throws and leaves the cursor where it was.
- Tests from the captured bytes; no live network in the suite.
