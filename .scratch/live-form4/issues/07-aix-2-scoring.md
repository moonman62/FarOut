# 07: AIX-2 live scoring

**What to build:** The live methodology: strength derived from value and role, crowding inferred from drift and repeat filings, actor alpha shrunk toward role priors, P/S half-lives, and reported components under `aix-2`. Signals without a usable price stay out of the index.

**Blocked by:** 03, 06

**Status:** ready-for-agent

- [ ] Strength follows the value tiers, purchase-role bonus, sale penalty, plan penalty and cluster bonus, clamped 1–5.
- [ ] Crowding is computed from realized drift and same-direction filings in the last 30 days, clamped.
- [ ] Alpha starts at the role prior and moves with cohort evidence under k=20 shrinkage, clamped, and is unusable below five cohorts.
- [ ] Half-lives and expected moves differ for purchases and sales as specified; cluster kind floors at strength 4.
- [ ] Live payloads carry `aix-2`; demo payloads remain `aix-1`; versions are never compared.
- [ ] Components and reasons explain every live score, including the derived strength and crowding.
- [ ] An unpriced signal enters history but contributes nothing to AIX.
