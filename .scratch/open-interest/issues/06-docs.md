Status: ready-for-agent
Blocked by: 03, 04, 05

# Docs: ADR and design

## What

Record the decisions and the surface rules a reader would otherwise re-derive.

## Work

- `docs/adr/0013-cot-percentile-baselines.md`: why percentiles over typed thresholds, why an
  observation floor, and the three-year window.
- `docs/adr/0014-root-level-cover.md`: why cover moved to the root, what the per-contract version got
  wrong, and that a month is a notice subject, not a supply subject.
- `docs/DESIGN.md`: the cohort block on a contract dossier — net shares, the percentile, the held state
  under the floor.
- `GLOSSARY.md`: `Net share`, `Percentile baseline`, `Held observation`; retire `Paper interest` if the
  root series changes its meaning.

## Acceptance

- Both ADRs name the alternative that lost.
- DESIGN covers the held state and the `unavailable` cover.
- The glossary has no term the code names differently.
