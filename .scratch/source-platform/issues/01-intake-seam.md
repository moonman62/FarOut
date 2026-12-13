# 01: Intake seam prefactor

**What to build:** One intake module used by nightly, backfill and retry: fetch, raw naming and hash, store or tolerated deletion, attribution, typed outcome. Callers keep cursor, page and dry-run policy. Existing Form 4 behaviour is unchanged.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Nightly, backfill and retry all call the one intake function.
- [ ] Outcomes are typed: parsed, rejected, deleted, skipped, error, throttled, dry.
- [ ] Intake owns its store/deletion transaction; callers advance cursors after the outcome.
- [ ] Backfill gains the document-URL fallback and run attribution it lacked.
- [ ] An existing Form 4 fixture suite passes without behaviour edits.
- [ ] Two-adapter contract tests cover both jobs through the same seam.
