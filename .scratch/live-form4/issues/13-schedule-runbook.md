# 13: Nightly schedule and operator runbook

**What to build:** The unattended path: a Windows scheduled task at 23:30 ET, the contact User-Agent setting, catch-up after downtime, a manual recovery command and a runbook covering failed runs, throttling, unpriced days and the success read.

**Blocked by:** 04

**Status:** done

- [x] A scheduled task runs the ingest nightly at 23:30 ET without a console window.
  - `scripts/schedule-task.ps1` registers a hidden, windowless task; `scripts/nightly-ingest.ps1` computes 23:30 America/New_York from any local zone and waits for it. See `docs/RUNBOOK.md` Â§1â€“2.
- [x] The contact User-Agent is configured in one place and refuses to run ingest while unset.
  - `data/contact.txt` via `pnpm contact --email=...`; `src/contact.js` guards the ingest, universe refresh and transport before any call. Covered by `test/contact.test.js`.
- [x] A missed night is caught up on the next run within seven days.
  - Existing cursor floor in `src/discovery.js`; a throttled run leaves cursors alone and `pnpm ingest:resume` continues from them. Covered by `test/discovery.test.js` and `test/throttle.test.js`.
- [x] A 403/429 backs off and is reported, with a command to resume after recovery.
  - Transport backoff plus a failed `throttled` run, a 15-minute cooldown, status fields and `pnpm ingest:resume`. Covered by `test/throttle.test.js`.
- [x] The runbook covers throttle recovery, failed parser cases, unpriced data and reading the success verdict.
  - `docs/RUNBOOK.md` Â§5â€“9; `pnpm filings:retry` re-opens a rejection and `pnpm ledger` reads the ADR-0006 verdict.
- [x] The task logs to a rotating file and the health strip reflects the last run.
  - `src/rotating-log.js` (5 MB Ã— 5) writes `data/logs/ingest.log`; the desk rail and `GET /api/v1/ingest/status` show last run, rejects, last success and throttle. Covered by `test/rotating-log.test.js` and `test/ingest-status.test.js`.
- [x] Stopping or disabling the task is documented.
  - `docs/RUNBOOK.md` Â§11 (`Stop-ScheduledTask`, `Disable-ScheduledTask`, `pnpm schedule:unregister`).

Evidence: `pnpm test` (255 passing, including offline fake transports and pwsh `-Plan`/`-Show` checks) and `pnpm smoke`. No live network needed in tests.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

