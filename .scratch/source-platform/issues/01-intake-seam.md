# 01: Intake seam prefactor

**What to build:** One intake module used by nightly, backfill and retry: fetch, raw naming and hash, store or tolerated deletion, attribution, typed outcome. Callers keep cursor, page and dry-run policy. Existing Form 4 behaviour is unchanged.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Nightly, backfill and retry all call the one intake function.
- [x] Outcomes are typed: parsed, rejected, deleted, skipped, error, throttled, dry.
- [x] Intake owns its store/deletion transaction; callers advance cursors after the outcome.
- [x] Backfill gains the document-URL fallback and run attribution it lacked.
- [x] An existing Form 4 fixture suite passes without behaviour edits.
- [x] Two-adapter contract tests cover both jobs through the same seam.

## Comments

- `src/intake.js` is the seam: fetch, raw naming plus SHA-256 content hash, store or tolerated
  deletion, run attribution, typed outcome. Nightly, backfill and retry call it; cursors, pages and
  dry-run listing stay with the callers.
- `pnpm check` (378 tests) and `pnpm smoke` are green. `test/intake.test.js` drives nightly and
  backfill through the same fake transport; `test/filings-retry.test.js` covers retry.

