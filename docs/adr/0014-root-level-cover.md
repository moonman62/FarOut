# ADR 0014 — cover is a root measure, not a contract measure

Status: accepted (2026-12-14)

## Context

`futures-physicals` shipped cover as registered stock for a delivery month divided by that month's open
interest. Both halves were wrong. COMEX reports depository stock per **metal**, not per month, so the
per-contract rows held the same metal-wide number repeatedly; and CFTC reports open interest per
**market**, again not per month. A December row's "cover" was therefore a metal figure over a
nonexistent per-month denominator, which is why it never computed and always read `unavailable`.

## Decision

Registered stock and open interest are both keyed by root (`metal_registered_stock`,
`metal_open_interest`). Cover is their quotient, fired at most once per root per day, and hung on the
root's front contract because that is the month a squeeze trades. `contract_open_interest` and the
per-contract `registered_stock` table are retired; the old table stays dormant rather than paying a
rename on every open.

## Considered options

- **Keep the per-contract rows and sum them.** Summing two months of the same metal figure double-counts
  it, which is the exact error this ADR corrects.
- **Ask the exchange for per-month stock.** It does not publish one; the depository reports are by metal
  and the warehouse receipts are not a series.

## Consequences

A contract dossier's cover is its root's cover, so two months of one metal always show the same number.
That is correct and needs saying in the UI copy rather than looking like a bug. A delivery month keeps
what is genuinely per-month: its notice tape and its first notice day.
