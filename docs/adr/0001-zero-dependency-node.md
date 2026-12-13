# ADR 0001 — Zero-dependency Node + built-in SQLite

Status: superseded by ADR-0009 (2026-12-13) for the runtime-package clause; the Node-only, built-in-SQLite and no-bundler decisions stand.

## Context

FarOut is a local, single-user desk. It must run after a clone without native builds or a package resolution step, and it must stay auditable.

## Decision

Node.js ESM only; no runtime packages. HTTP from `node:http`, storage from `node:sqlite`, tests from `node:test`. The front end is plain ES modules with no bundler. `pnpm` scripts are just aliases.

## Consequences

- No supply-chain surface, no lockfile drift, offline after checkout.
- `node:sqlite` is marked experimental (warning suppressed in scripts) and may change; pinning Node ≥ 22.5 is documented.
- Hand-rolled routing and DOM code, so conventions matter more; `AGENTS.md` covers them.
- If `node:sqlite` breaks, swap behind `src/db.js` for `better-sqlite3` or Postgres without touching routes.
