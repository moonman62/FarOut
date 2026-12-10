# ADR 0007 — AIX-2: live strength, live crowding, learned actor alpha

Status: accepted (2026-12-10)

## Context

AIX-1 assumed adapter-supplied strength and crowding and seeded actor reliability. Live Form 4 gives none of those: strength must be derived, crowding must be inferred without a coverage feed, and alpha must be learned from the ledger.

## Decision

Bump the methodology to `aix-2`.

- **Strength from value and role.** Base 1–5 from transaction value (<$50k, <$150k, <$500k, <$2M, above), +1 for a purchase by CEO/CFO/10% owner, −1 for a flagged 10b5-1 sale, −1 for any sale, +1 when three or more same-direction filings hit the issuer within five trading days, clamped 1–5. A derived purchase cluster is `cluster_buy` and a derived sale cluster is `cluster_sell`; both are floored at 4.
- **Crowding inferred, not supplied:** `clamp(0.10 + 0.45 × min(1, realized/expected) + 0.10 × (same-direction filings in 30 days − 1), 0.05, 0.95)`.
- **Alpha learned by shrinkage:** `posterior = (n × empirical + 20 × role_prior) / (n + 20)`; empirical is the direction-signed 20-day cohort hit rate; role priors CEO .65, CFO .55, director .50, 10% owner .60; usable at n ≥ 5; clamp 0.15–0.90.
- **Half-lives:** P 21 days, S 24, cluster 18 — for both cluster directions. Expected moves: P 5%, S 4%, sale cluster 4%.

## Consequences

- Strength and crowding are now defensible from primary data rather than authored.
- An actor's first signals sit near the role prior and move only with evidence.
- The formula stays explainable: every component is still reported.
- AIX-1 and AIX-2 scores are not comparable; payloads carry the version.
- Value-based strength favours wealthy insiders; share-count and ownership-relative sizing are a known gap.
