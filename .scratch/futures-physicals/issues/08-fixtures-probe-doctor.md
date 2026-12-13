Status: ready-for-agent
Blocked by: 03, 04

# Fixtures, probe and doctor

## What

Deterministic demo contracts, a read-only recon command, and go-live health.

## Work

- `scripts/seed.js`: `SI Z26` draining registrations into a notice queue with a rising unstopped share, `GC Z26` flat, `HG Z26` with a cancellation surge and no notices. Dates derive from the existing fixture epoch; first notice days are real ISO dates derived the same way.
- `scripts/comex-probe.js` + `pnpm comex:probe`: fetch one registrar report and one notice report, print metal rows, registered, cancelled, cover and unstopped share, write nothing.
- `scripts/doctor.js`: contract count, contracts with an `unavailable` cover state, and the age in days of the newest registered series row per root; fail on a non-ISO first notice day.
- `AGENTS.md` run block gains the probe line; `docs/RUNBOOK.md` gains the go-live order and the failure states.

## Acceptance

- `pnpm seed` twice yields byte-identical demo databases.
- The probe against live pages prints rows for three metals and writes no file.
- `doctor` fails when a seeded contract's first notice day is `"soon"`.
- `pnpm check` green.
