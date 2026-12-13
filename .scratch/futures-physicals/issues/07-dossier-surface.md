Status: ready-for-agent
Blocked by: 03, 04

# Contract dossier surface

## What

Render a contract subject on the existing dossier without inventing a route.

## Work

- `src/dossier.js` and the dossier route: when `subject_class = 'contract'`, add a `contract` key to the payload with root, delivery month, first notice day, the latest registered/cancelled pair, cover and cover state, and the last 30 sessions of both series.
- `public/views/dossier.js`: a contract banner block above the signals — root and month, first notice day, cover with its state in the cover-state colour, latest registered and cancelled. Then a physical series table (session, registered, cancelled, notices, stopped) and the notice tape. No headline, no standfirst.
- Issuer-only blocks (float, market cap, coverage, holders) are hidden for a contract; the signals list, filters and brief stay.
- Empty series renders the named empty state, never a zero.
- The brief gains the contract facts and its unknowns.

## Acceptance

- A seeded `SIZ26` dossier shows banner, series, tape and its two notice signals; `GCZ26` shows a flat series without fabricating a signal.
- An issuer dossier is pixel-identical to before the change.
- Both themes, 1440 and 390 widths, screenshots captured and reviewed.
- An empty series and an `unavailable` cover render their named states.
