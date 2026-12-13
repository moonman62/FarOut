# v0.2 acceptance record — 2026-12-10

Scope: the v0.2 live-insider chapter against `.scratch/live-form4/spec.md` and tickets 01–13. This is a record of what was verified in the build session, not a claim that the success read has passed.

## Verified

- Full suite: 592 tests, 592 pass, 0 fail; `pnpm smoke` passes all endpoints.
- Real EDGAR ingest on a three-ticker universe, backdated to 2026-12-09: three issuers polled, two filings fetched, one live `plan_exit` signal stored with accession provenance and a fallback close, one non-P/S filing rejected into the inbox with a reason, sector captured and a sector benchmark attached, two cohorts opened, `as_of` stamped to the injected day, status `ok`.
- A later refetch of an older 4/A keeps the newest document current; CLI and API verdicts share one implementation.
- Live and demo modes are isolated: live reports `demo:false`, `aix-4`, an honest empty state; demo reports `demo:true`, `aix-1`, 70 fixture signals and no ledger page.
- Desktop and 390 px probes on opportunities, dossier, ledger, filings, signals, actors, watchlist, alerts and methodology: no console errors, no horizontal overflow.
- The Windows task `\FarOut\FarOut nightly ingest` is registered, Ready, windowless, at 23:30 with catch-up, and points at this working copy.

## Pending operator runs

- Five consecutive clean trading nights (the done criterion for ingest).
- A full 515-name ingest: budget roughly an hour at 1 req/s, the OCC stage and the paced price pass.
- The twelve-month calibration backfill, in `--limit` batches, before the 60-day read.
- Replace the placeholder contact `dev@farout.local` with a monitored address.
- The first success read is 60 trading days after go-live; the kill clock is 120.

## Known limits at this point

- Success, IC and drawdown are thin until the sample grows; thresholds are pre-registered and labelled thin.
- Yahoo is unofficial and can leave unpriced days; the ledger waits rather than guesses.
- The schedule is Windows-only and tied to this machine; a powered-off host heals on the next boot within the seven-day catch-up.
- Crowding is inferred, never measured from a coverage feed; actor alpha is shrunk but early.
- No execution, intraday data or 13F lens yet; positioning has stored prints but no classifier until ticket 05.
