# ADR 0004 — Human UI and agents share one API

Status: accepted (2026-12-10)

## Context

Agent access is a first-class user. Bolting an API onto UI-shaped internals produces a second, weaker model.

## Decision

The SPA consumes `/api/v1/*` with the same key an agent uses. There are no private endpoints. Responses carry explicit `unknowns`, `provenance` and machine guidance; the UI renders those fields rather than recomputing them.

## Consequences

- Semantic parity: anything a human sees, an agent can fetch, and vice versa.
- API shapes must serve both audiences; a purpose-built brief endpoint keeps dossiers from bloating.
- Auth is shared, so the local key gates the UI too. Bootstrap is loopback-only.
- UI work is API-contract work; breaking changes need a version bump.
