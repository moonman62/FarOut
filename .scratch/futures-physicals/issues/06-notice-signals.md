Status: ready-for-agent
Blocked by: 02, 04

# Notice signals and the delivery window

## What

Derive `notice_unstopped` and `notice_queue_build`, gated to the delivery window.

## Work

- `src/physicals.js`: `unstoppedShare(notices, stopped)` and `queueBuildSignal(notices, openInterest)`.
- Both kinds fire only when the report day is within `DELIVERY_WINDOW_DAYS` before the contract's first notice day; outside it the rows are stored but no signal is emitted, and the inbox note counts the suppressed rows.
- A contract with no first notice day on record emits nothing and is surfaced in the note.
- Detail text names notices, stopped, the share and the days to first notice day.
- Day-one notices are the first publication day of the delivery month; later days use that day's count against paper interest.

## Acceptance

- 50% unstopped does not fire, 51% does.
- 20% of paper interest does not fire, 21% does.
- The same report 31 days before first notice day emits nothing, 30 days before it fires.
- A missing first notice day is in the note and does not throw.
- Tests per case.
