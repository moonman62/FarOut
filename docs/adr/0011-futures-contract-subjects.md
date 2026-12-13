# ADR 0011 — a futures contract is a subject, not an issuer

Status: accepted (2026-12-13)

## Context

Every signal so far hangs off an issuer. `signals.ticker` is `NOT NULL` and references `issuers`, the
dossier is an issuer view, alerts key on a ticker and AIX is issuer-level. The futures lens has to
name something that is not a company: `GC Z26` is a delivery month, not an entity, and two delivery
months of the same metal differ in supply.

## Decision

Store a contract as an `issuers` row with `subject_class = 'contract'`, `cik = ''`, and four columns: `contract_root`, `contract_month`, `contract_first_notice_day` and
`contract_open_interest`. The equity-only paths that sweep the table (universe refresh, price and
float fetches, the alias table) skip contract rows; `listIssuers` takes an optional `subjectClass`
filter rather than hiding half the table unconditionally.

`src/contracts.js` owns the key: `GC` + `Z26` → `GCZ26`. The key is immutable at roll, so December
stays `GCZ26` when January becomes front and a signal never drifts to another contract mid-life.

## Considered options

- **A `contracts` table with a nullable `signals.ticker`.** Cleaner in the abstract, and the reason
  it lost is that the dossier, alerts, cohorts, the ledger and the whole signal mapping all take a
  ticker. Relaxing it would edit every one of them and still leave two lookups where there is one.
- **Mapping every physical print onto an equity proxy.** Deferred, not rejected: a silver squeeze is
  about December silver, and the proxy adds a basis question nobody can answer during one. The
  contract subject is the thing a later mapping layer would hang off.
- **A synthetic CIK per contract.** Useless — nothing could resolve it, and `''` is already the
  convention for a discovered stub.

## Consequences

`issuers` now holds two kinds of row, so a query that forgets to filter counts contracts as equities.
The column is the reminder. A contract has no price series, so `price_at_disclosure` stays `0` with
`price_fallback = 0` rather than a fabricated close.
