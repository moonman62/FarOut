# ADR 0008 — AIX-3: descriptor-driven congressional scoring

Status: accepted (2026-12-13)

## Context

ADR-0007 stood up AIX-2 for Form 4. Congressional disclosure needs a different strength path: the
filed amount is a coarse range, the filer is often not the trader, and eligibility turns on a
committee jurisdiction rather than on the trade alone. The source contract already carries trust,
lag, eligibility and expected move on the descriptor, so the congressional shape belongs there, not
in a `source === "house-ptr"` branch.

## Decision

Bump the live methodology to `aix-3`.

- **The descriptor declares the scoring shape.** A source carries `strength_model`, `half_life`,
  `relationship_discount` and, for the band model, `band_cap`, `band_unknown` and `band_tiers`.
  Validation requires and freezes them; `sourceFields` copies them onto every signal.
- **Band-midpoint strength.** The reported band's midpoint runs through the value tiers, base 1–5,
  clamped at `band_cap` 4. Committee fit adds one tier to a maximum of 5. An unknown band holds
  `band_unknown` (3). A Form 4 source keeps the AIX-2 value-and-role model via `value_role`.
- **Fit is a live join.** The member actor's current `member_committees` assignments are matched
  against the sector's mapped jurisdictions. Unresolved actors are never fit and stay out of AIX.
- **Spouse and dependent rows discount posterior alpha** by the descriptor's
  `relationship_discount` (0.8). The member remains the actor.
- **Lateness is statutory.** Due is the earlier of 30 days after notification and 45 days after the
  trade. Every late filing is flagged; more than 45 days also emits a separate `late_disclosure`
  signal with its own kind params (14d, 3%).
- **AIX-1 is untouched.** Demo fixtures keep the authored model.

## Consequences

- Adding a congressional-shaped source touches its descriptor and parser, not the scorer.
- Every component that moves a congressional score is reported, including fit, band and
  relationship; a held-out row says which gate held it.
- AIX-3 scores are not comparable with AIX-2. Live databases are stamped `aix-3` on open.
- Coarse bands still over-trust a midpoint; band width is a known gap, as is sector mapping breadth.
- The transport/infrastructure committee code `PW00` is part of the mapped jurisdiction set even though
  the source-platform spec names only the commerce/infrastructure committee generically.
