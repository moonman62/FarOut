# ADR 0002 — Scores are computed at read time, not stored

Status: accepted (2026-12-10)

## Context

An asymmetry score depends on wall-clock age, current price drift and the weights of the day. Storing it means staleness and a backfill pipeline.

## Decision

`src/scoring.js` computes AIX per request from rows and an injected `now`. Nothing score-shaped is written to the database. Every payload reports its components and `methodology_version`.

## Consequences

- Weight changes take effect immediately and rank shifts are explainable.
- CPU cost per request is trivial at this universe size; a cache keyed by `(issuer, minute)` can be added later without changing contracts.
- History of rank is not recorded. Add `score_snapshots` when needed for charting.
