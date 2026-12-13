# 01: Positioning contract extensions

**What to build:** Source-contract support for threshold signals with publication dates and no actor: new kinds, a ratio-tiers strength model, a corroboration eligibility rule, and `publication_date`/`settlement_date`/`ratio`/`days_to_cover` fields.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] `unusual_put_volume` is a kind under positioning with its own half-life and expected move.
- [ ] `ratio_tiers` strength model is validated and maps multiples to 1–5.
- [ ] `corroborated_or_high` rule is registered and testable.
- [ ] New signal columns plus migration tests exist.
- [ ] A fake structural source with no actor passes both jobs.
