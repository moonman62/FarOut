# ADR 0017 — a metal is one record

Status: accepted (2026-12-14)

## Context

A metal's root was restated in seven places — the contract catalogue, the workbook filename, the CFTC
market name, two report-word patterns, the stub's industry label, the root list. Adding a metal meant
editing each, and a missed one failed at run time in the middle of a report.

ADR-0011 said a new root is a spec decision, which still holds: the record makes adding one cheap, not
automatic.

## Decision

`src/metals.js` holds one frozen record per metal: root, label, workbook, CFTC market, report pattern,
unit. `config` re-exports the workbook map and the market map from it, `contracts` derives its labels,
and the parsers look up by pattern. Thresholds stay out — AIX-4 and the percentile own them.

## Considered options

- **Keep the pieces where they are.** Seven edits per metal, each verified only by running a report.
- **One big config object including thresholds.** Tempting, and it would put percentile tuning beside
  report-word regexes for no reason.

## Consequences

Adding a metal is a row plus a spec note. `metals.js` is the place a reader looks for "what do we trade",
and the exchange's exact filename spelling lives beside the reason it matters (the archive is
case-sensitive about it).
