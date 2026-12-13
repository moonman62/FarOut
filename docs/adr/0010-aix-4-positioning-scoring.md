# ADR 0010 — AIX-4: structural positioning scoring

Status: accepted (2026-12-13)

## Context

ADR-0008 made the descriptor carry the congressional scoring shape. Positioning is the second
structural lens and the same argument applies: a threshold print has no actor, its strength is a
multiple of a baseline, and its decay is shorter than any filing. Putting the shape in the source
descriptor keeps the scorer free of a source id.

The OCC client (ticket 04) stores the daily aggregate before classification. The scoring model it
feeds has to exist at the same time so ticket 05 only writes the classifier.

## Decision

Bump the live methodology to `aix-4`.

- **Ratio-tiers strength.** The new `ratio_tiers` model maps an ascending threshold multiple to
  strength 1–5, one tier per edge reached. An unknown ratio holds the midpoint 3. The options
  descriptor declares `[4, 6, 8, 12]`.
- **The descriptor owns positioning decay.** The options source declares an 8-day half-life, 7%
  expected move and provenance floor 0.7. The options kinds stay out of the live kind table, so the
  descriptor is the only source of those values and no source id appears in `kindParams`.
- **No actor.** Structural rows carry no `actor_id`; reliability uses the structural constant and
  alpha stays null.
- **Book gate, not index gate.** A positioning row is index-eligible alone. `corroborated_or_high`
  demands a same-direction second lens or AIX ≥ 72 before a book slot.
- **AIX-1 and every earlier live version are untouched.** Demo fixtures keep `aix-1`.

## Consequences

- Ticket 05 can emit a ratio and a direction; strength, decay and the book gate already read the
  descriptor.
- A lone options print is visible and scored without owning a book slot; a same-lens repeat is not
  corroboration.
- AIX-4 scores are not comparable with AIX-3. A live database is re-stamped `aix-4` on open.
- The skew proxy stays fragile: thin open-interest coverage falls back to volume-only, and that is a
  property of the data, not a scoring branch.
