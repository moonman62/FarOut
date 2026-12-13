Status: done
Blocked by: 01

# Delivery notice source

## What

A `comex-notices` source that fetches the daily delivery notice report and writes the notice tape.

## Work

- Module in `src/sources/comex-notices.js` on the same contract as the registrar source.
- Parse yields one row per contract and day: notices filed, notices stopped. A notice row for a contract outside the tracked set is counted in the note, not stored.
- `store` writes `delivery_notice(ticker, d, notices, stopped)` and the inbox row.
- An empty day â€” a real publication with no deliveries â€” is `parsed` with the note `no notices published` and advances the cursor.
- First notice day is read from the contract stub and recorded on the signal path, not patched per source.
- Series table added to `src/schema.sql`.

## Acceptance

- A captured real report parses to rows with filed and stopped counts.
- An empty publication stores `parsed` with the empty-day note and does not retry the day.
- A notice for an untracked contract is noted and skipped.
- Tests from the captured bytes.
