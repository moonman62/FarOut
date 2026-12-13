# ADR 0010 — AIX-4: structural positioning through the source contract

Status: accepted (2026-12-13)

## Context

Positioning is the third lens: a sourced print of where the book leans, not another actor's trade.
Short interest is published on FINRA's statutory cycle and options activity is an exchange print;
neither carries a person to weight. The source contract already carries trust, lag, eligibility,
strength model and decay, and ADR-0008 proved a descriptor can carry a scoring shape without a
scorer branch. Positioning needs the same treatment, with a stricter book gate than the index.

Both positioning clients (tickets 02 and 04) store a structural aggregate before classification, and
the scoring model they feed has to exist at the same time so ticket 05 only writes the classifier.
The two branches made the same decision in parallel; this ADR is the single record of it.

## Decision

Bump the live methodology to `aix-4`.

- **A ratio strength model.** `strength_model: "ratio_tiers"` derives 1–5 from a threshold multiple:
  each ascending `ratio_tiers` edge the row's `ratio` reaches adds a tier. An unknown ratio holds
  the midpoint (3), never the bottom tier. `sourceFields` copies the model and its edges onto the
  row, so the scorer never names a source.
- **A structural descriptor.** A positioning source declares `provenance_floor 0.7`, its own
  `half_life`, its own threshold edges and `corroborated_or_high`. The edges are per source because
  the unit differs: short interest divides by its 20% statutory threshold (`[1.5, 2, 3, 4]`, 10-day
  half-life) and options volume runs against its 20-day median (`[4, 6, 8, 12]`, 8-day half-life,
  7% expected move). The positioning kinds stay out of the live kind table, so each descriptor is
  the only source of its decay and expected move.
- **No actor.** Structural rows carry no `actor_id`; reliability uses the structural constant and
  alpha stays null.
- **Index alone, book on corroboration or high AIX.** `corroborated_or_high` is true for the index
  and asks a second predicate for a book slot: a same-direction second lens within 45 days, or
  AIX ≥ `POSITIONING_BOOK_AIX` (72). No source id is read by the scorer.
- **AIX-1 and every earlier live version are untouched.** Demo fixtures keep the authored model.
  Live databases are stamped `aix-4` on open; scores never compare across versions.

## Consequences

- A positioning print can lift an issuer's index without a single print taking a book slot.
- Cohorts still open for every priced positioning row, so the gate is measurable either way.
- Ticket 05 can emit a ratio and a direction; strength, decay and the book gate already read the
  descriptor.
- A source's edges are data. Retuning them is a descriptor change plus `ratio_tiers` on the row,
  not a scorer edit; a fitted edge still needs a methodology bump.
- A same-lens repeat is not corroboration, and a thin OCC symbol falls back to volume-only; both are
  properties of the data, not scoring branches.
- The corroboration gate is proved by test, not implied.
