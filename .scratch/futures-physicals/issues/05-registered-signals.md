Status: ready-for-agent
Blocked by: 02, 03

# Registered-stock signals

## What

Derive `registered_cover_low` and `warrant_cancel_surge` from the registered series.

## Work

- `src/physicals.js`, I/O-free: `registeredCover(registered, openInterest)` → `{ days, state }` with state `reported` or `unavailable`; `coverSignal(current, prior, oi)`; `cancelSignal(cancelled, registered)`.
- The drain leg compares with the row 10 sessions back, not with yesterday, and only fires when that row exists.
- `store` on the registrar source classifies both kinds per metal behind `subject_class = 'contract'`, one signal per kind per metal per day, `informed_at` the trade date, `observed_at` the publication.
- `anticipatory = 1` on both kinds.
- Detail text names the actual numbers: registered, the 10-session change, cover and its state.
- Open interest is looked up from the notice/contract facts; where absent the signal still fires on the drain leg and the detail says cover unavailable.

## Acceptance

- Cover below three days fires strength by tiers; 3.0 exactly does not fire.
- A 29% drain over 10 sessions does not fire, 31% does.
- Cancelled at 20% of registered does not fire, 21% does.
- Missing open interest yields `unavailable` and never a zero cover.
- Tests per case, including the exact-edge ones.
