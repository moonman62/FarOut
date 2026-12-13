# 03: Short-interest signals

**What to build:** Parse the FINRA CSV to universe issuers by CIK, detect surge and drop against the prior cycle, handle class shares, sentinel days-to-cover and zero ADV, and emit threshold-only signals with dates, ratio and days-to-cover.

**Blocked by:** 02

**Status:** resolved

- [x] Symbols map to universe CIKs including class-share flattening.
- [x] Surge/drop fire only past 20% change, 0.5% float and DTC 2.
- [x] `999.99` and zero ADV become explicit states, never numeric noise.
- [x] Quiet names emit nothing; a cycle rerun stores nothing twice.
- [x] `informed_at` is settlement, `observed_at` publication; scoring ages on publication.

## Comments

Implemented on `ticket/pos-03`. `src/short-interest.js` is the pure parser/threshold module:
`symbolCode` maps through the active universe, exact ticker first and then the flattened form, so
`BRKB` is `BRK.B` without being a `BRK` prefix match. The store re-reads the prior retained cycle's
raw bytes and uses its current position as the denominator; the 20% change floor, 0.5% float floor
and days-to-cover 2 gate every signal. `999.99` and zero ADV are carried as explicit no-cover states.
Signals are keyed `(settlement, symbol)`, so a rerun upserts. `informed_at` is the settlement,
`observed_at` is the publication day and scoring ages on publication. Proven in
`test/short-signals.test.js`.

Live temp-DB intake on the 2026-11-30 cycle mapped 21 of 22,555 rows to a 22-name universe and
emitted one threshold signal; the 2026-11-13 prior cycle was retained and re-read for the
comparison.

## Risks for 05 (and 08)

- Live issuers carry `float_shares` 0 until a float enrichment exists; the float gate is skipped and
  named on the signal, so the 0.5% floor is not currently proven on the live desk.
- The 12-month backfill (08) walks cycles newest first today; a cycle stored before its older prior
  exists compares with nothing. Store oldest-first, or re-store a cycle once its prior lands.
- Raw prior cycles are pruned after 90 days when no cohort is open; an old cycle re-run without its
  prior names the loss and emits nothing.
