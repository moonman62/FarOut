# 01: Positioning contract extensions

**What to build:** Source-contract support for threshold signals with publication dates and no actor: new kinds, a ratio-tiers strength model, a corroboration eligibility rule, and `publication_date`/`settlement_date`/`ratio`/`days_to_cover` fields.

**Blocked by:** None

**Status:** resolved

- [x] `unusual_put_volume` is a kind under positioning with its own half-life and expected move.
- [x] `ratio_tiers` strength model is validated and maps multiples to 1–5.
- [x] `corroborated_or_high` rule is registered and testable.
- [x] New signal columns plus migration tests exist.
- [x] A fake structural source with no actor passes both jobs.

## Comments

The contract now carries a separate book predicate beside the index predicate: `corroborated_or_high`
is index-eligible alone and book-eligible only on a same-direction second lens or AIX ≥ 72. Signal
rows carry `publication_date`, `settlement_date`, `ratio`, `days_to_cover` and the descriptor's
`ratio_tiers` as `ratio_tiers_json`. Proven in `test/positioning-contract.test.js`,
`test/positioning-columns.test.js` and `test/positioning-source.test.js`.
