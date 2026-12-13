# ADR 0012 — the physical lens indexes but never books

Status: accepted (2026-12-13)

## Context

The positioning lens is index-eligible alone but needs a same-direction second lens or AIX 72 before
it can reach a paper book (ADR-0010). The futures lens could take the same gate, or a stricter one,
or none. Physical evidence is thin: four ratio prints whose whole claim is that paper outruns metal,
with no price series behind a contract and no actor to weight.

## Decision

`eligibility_rule: always` — every threshold print reaches the index — and no book slot. A contract is
research, not a pick. Nothing in the ledger, the book builder or the ledger-day rules changes.

Thresholds are absolute, never relative to each contract's own recent range: cover under three days,
registered down 30% over ten sessions, withdrawals over 20% of registered, day-one notices over 2% of
paper interest, unmatched notices over half a day's notices. The notice kinds additionally fire only
inside the thirty days before first notice day.

## Considered options

- **`corroborated_or_high`, the positioning gate.** It works, and it would put contracts in the book
  before anything prices a contract: cover and queue building both need open interest, which the CME
  reports do not carry. A book of unpriced rows is worse than no book.
- **Two lenses (`stock` and `weight`) so the pair corroborates itself.** Correct eventually, but it
  buys the gate at the price of building cohort positioning in the same pass. Revisit when the
  physical parse has proved itself and open interest has a source.
- **Dossier-only by policy.** Would have hidden the signals from the ranked tape for no reason.

## Consequences

Two of the four kinds are mostly silent until paper interest exists: `registered_cover_low` still
fires on its drain leg, and `notice_queue_build` never fires. `contract_open_interest` exists,
unfilled, so the day a source supplies it the kinds light up with no code change. A contract with no
first notice day emits no notice signal and is named in the inbox note.
