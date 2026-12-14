Status: done
Blocked by: 02, 03, 04

# Probe, fixtures and doctor

## What

Recon, deterministic fixtures and go-live health for the cohort lens.

## Work

- `scripts/cot-probe.js` + `pnpm cot:probe`: fetch the current archive, parse it, print per market the
  date, OI, each category's net and share, the percentiles and whether each kind would fire. Writes
  nothing.
- `scripts/seed.js`: cohort observations and OI for the three seeded roots, enough history to cross the
  observation floor in the fixture, and a dealer-extreme signal on silver.
- `scripts/doctor.js`: markets seen on the last report, markets with no observation in 10 days, and a
  contract with a `reported` cover but no OI row.
- Fixtures: one real archive slice under `test/fixtures/cot/`, trimmed to a few markets and a few weeks
  so it stays small.
- `AGENTS.md` and `docs/RUNBOOK.md` gain the probe and the recovery path.

## Acceptance

- The probe prints a full table for three markets and writes no file.
- `pnpm seed` twice is byte-identical and crosses the observation floor.
- Doctor fails on a contract with `reported` cover and no OI row.

## Live run

2026-12-14: pnpm cot:probe against the live archive printed GC/SI/HG with net shares against a held baseline and a zero fire count; pnpm doctor reported contracts 3, 0 root(s) without paper interest and passed.
