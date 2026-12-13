Status: ready-for-agent
Blocked by: 06, 07

# Docs: ADR, design, glossary residuals

## What

Record the decisions a future reader will otherwise re-litigate.

## Work

- `docs/adr/0011-futures-contract-subjects.md`: contract as pseudo-issuer, why not a separate subject table, and the roll-key immutability rule.
- `docs/adr/0012-physical-lens-no-book.md`: dossier-only, `always` eligibility, and what evidence would earn a book slot.
- `docs/DESIGN.md`: a futures section — banner, series table, the four kinds' wording, the named empty and unavailable states.
- `GLOSSARY.md`: any term the implementation settled differently from this spec (it already carries the physicals vocabulary).
- `docs/RUNBOOK.md` and `AGENTS.md`: only what ticket 08 did not cover.

## Acceptance

- Both ADRs state the alternatives that lost and why.
- `DESIGN.md` covers every state a contract page can show.
- The glossary has no term the code names differently.
