# 01: Live mode foundation

**What to build:** A mode switch between the existing demo desk and a new live desk on its own database. Live mode opens an honest empty desk: live banner, `demo: false`, `source` and `as_of` on payloads, all schema additions present. Demo mode behaves exactly as today.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `FAROUT_MODE=live` starts against a fresh live database and shows a live banner; demo mode is default for the fixture DB and still passes its tests.
- [ ] `demo` and `as_of` are read from database metadata, never hardcoded in payloads.
- [ ] Every API payload carries `source` and `as_of`; demo rows are labelled demo.
- [ ] The new columns and tables exist on both databases without altering fixture semantics.
- [ ] Switching modes never mixes rows: a live desk shows zero fixture signals, a demo desk shows zero live signals.
- [ ] The empty live desk explains how to run ingest rather than looking broken.
