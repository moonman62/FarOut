Status: ready-for-agent
Blocked by: 01, 02

# Root-level cover

## What

Move the cover denominator from the contract to the root and retire `contract_open_interest`.

## Work

- `registered_cover_low` reads root registered stock (sum of the tracked months' registered) over root
  open interest, fires at most once per root per day, and hangs off the front contract of that root.
- The front contract is the nearest unexpired month for the root; with none, no cover signal.
- `contract_open_interest` column and its readers go; `contractFacts` reports the root's cover and OI.
- The dossier's cover and paper-interest fields read the root series; a root without OI shows
  `unavailable` in both.
- Doctor's "cover reported without an OI row" check.

## Acceptance

- A root with OI and a thin cover fires once, on the front contract, and not on the back month.
- Two months' registrations are summed before dividing.
- A root with no OI emits nothing and reports `unavailable`.
- An older database drops cleanly from the retired column.
