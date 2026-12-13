# 09: Fixtures, probes and docs

**What to build:** Synthetic FINRA CSV and OCC JSON fixtures covering quiet, threshold, sentinel, class-share, thin-OI and ETF cases; probe scripts; source docs with attribution.

**Blocked by:** 05

**Status:** resolved

- [x] Every threshold and edge branch has an offline fixture.
- [x] `finra:probe` and `occ:probe` are read-only and documented.
- [x] Attribution and personal-use terms are recorded.
- [x] Full suite and UI probe stay green.

## Comments

The fixture set lives under `test/fixtures/finra/` (shared retained prior, quiet, exact threshold,
`999.99` sentinel, class shares, ETF lookalike, revision/split) and `test/fixtures/occ/` (shared
20-session baseline, quiet, both volume thresholds, thin OI, ETF). OCC names deliberately avoid the
06 history files. Each directory has a README naming the branch and the expected outcome.

`test/positioning-fixtures.test.js` drives every case through the real seam — intake, parser, store
and signals — then asks the alert gate (lone refusal, same-direction second lens, high-AIX escape),
recounts the publication-day alert and runs the ledger for the cohort/book split. Quiet cases assert
silence at every layer; reruns assert no duplicate. The cases use the official 2026-11-13 and
2026-11-30 Rule 4560 dates.

Both probes now export their check function so `test/probes.test.js` can drive them with a fake
transport and a committed fixture. The probe tests assert neither module opens the database or writes
a raw file, and the OCC probe passes `cacheDir: null`. Usage, what each probe touches and its
non-writes are in `docs/SOURCES.md` and the runbook outage sections; the command table marks both
read-only. Attribution, personal-use terms and the fact that the fixtures are synthetic rather than
captured files are in `docs/SOURCES.md` and both fixture READMEs.

Publication-day alert semantics are documented on the FINRA access policy: alerts key on the
publication day, never settlement; they are watchlist-only strength 4–5 and must clear the book gate;
an unpriced cycle waits for a close and a replay; a rerun recounts instead of duplicating.
