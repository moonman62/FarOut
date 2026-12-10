# 07: AIX-2 live scoring

**What to build:** The live methodology: strength derived from value and role, crowding inferred from drift and repeat filings, actor alpha shrunk toward role priors, P/S half-lives, and reported components under `aix-2`. Signals without a usable price stay out of the index.

**Blocked by:** 03, 06

**Status:** done

- [x] Strength follows the value tiers, purchase-role bonus, sale penalty, plan penalty and cluster bonus, clamped 1â€“5.
- [x] Crowding is computed from realized drift and same-direction filings in the last 30 days, clamped.
- [x] Alpha starts at the role prior and moves with cohort evidence under k=20 shrinkage, clamped, and is unusable below five cohorts.
- [x] Half-lives and expected moves differ for purchases and sales as specified; cluster kind floors at strength 4.
- [x] Live payloads carry `aix-2`; demo payloads remain `aix-1`; versions are never compared.
- [x] Components and reasons explain every live score, including the derived strength and crowding.
- [x] An unpriced signal enters history but contributes nothing to AIX.

## Completion

Implemented on integration/v0.2, reviewed and merged to main (118a280). Acceptance evidence is in the ticket tests and docs/live/acceptance.md.

