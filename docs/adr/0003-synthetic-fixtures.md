# ADR 0003 — Synthetic fixtures over real tickers

Status: accepted (2026-12-10)

## Context

Live feeds need keys, quotas and fragile scraping. Without data the product cannot be judged, and an empty shell hides design flaws.

## Decision

Ship a deterministic synthetic universe over real US tickers, real form types and plausible SEC permalinks. Label it `demo: true` everywhere. Define the adapter contract in `docs/DATA.md` before writing any adapter.

## Consequences

- The whole product is exercisable offline and in tests.
- Users may mistake fixture events for real ones; the banner, brief field and docs repeat the disclaimer.
- Fixture crowds and alphas are authored, so scores look cleaner than live data will. Adapters must set crowding honestly.
- Swapping in a provider touches only ingest: the schema and scoring do not change.
