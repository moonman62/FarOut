# 01: Live mode foundation

**What to build:** A mode switch between the existing demo desk and a new live desk on its own database. Live mode opens an honest empty desk: live banner, `demo: false`, `source` and `as_of` on payloads, all schema additions present. Demo mode behaves exactly as today.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `FAROUT_MODE=live` starts against a fresh live database and shows a live banner; demo mode is default for the fixture DB and still passes its tests.
- [x] `demo` and `as_of` are read from database metadata, never hardcoded in payloads.
- [x] Every API payload carries `source` and `as_of`; demo rows are labelled demo.
- [x] The new columns and tables exist on both databases without altering fixture semantics.
- [x] Switching modes never mixes rows: a live desk shows zero fixture signals, a demo desk shows zero live signals.
- [x] The empty live desk explains how to run ingest rather than looking broken.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

