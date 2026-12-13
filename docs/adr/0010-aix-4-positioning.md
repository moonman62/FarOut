# ADR 0010 — AIX-4: structural positioning through the source contract

Status: accepted (2026-12-13)

## Context

Positioning is the third lens: a sourced print of where the book leans, not another actor's trade.
Short interest is published on FINRA's statutory cycle and options activity is an exchange print;
neither carries a person to weight. The source contract already carries trust, lag, eligibility,
strength model and decay, and ADR-0008 proved a descriptor can carry a scoring shape without a
scorer branch. Positioning needs the same treatment, with a stricter book gate than the index.

## Decision

Bump the live methodology to `aix-4`.

- **A ratio strength model.** `strength_model: "ratio_tiers"` derives 1–5 from a threshold multiple:
  each ascending `ratio_tiers` edge the row's `ratio` reaches adds a tier. An unknown ratio holds
  the midpoint (3), never the bottom tier. `sourceFields` copies the model and its edges onto the
  row, so the scorer never names a source.
- **A structural descriptor.** A positioning source declares `provenance_floor 0.7`, a short
  `half_life` (10 days for short interest), its threshold edges and `corroborated_or_high`.
- **Index alone, book on corroboration or high AIX.** `corroborated_or_high` is true for the index
  and asks a second predicate for a book slot: a same-direction second lens within 45 days, or
  AIX ≥ `POSITIONING_BOOK_AIX` (72). No source id is read by the scorer.
- **AIX-1 is untouched.** Demo fixtures keep the authored model. Live databases are stamped `aix-4`
  on open; scores never compare across versions.

## Consequences

- A positioning print can lift an issuer's index without a single print taking a book slot.
- Cohorts still open for every priced positioning row, so the gate is measurable either way.
- A source's edges are data. Retuning them is a descriptor change plus `ratio_tiers` on the row,
  not a scorer edit; a fitted edge still needs a methodology bump.
- The corroboration gate is proved by test, not implied.
