Status: ready-for-agent
Blocked by: none

# Contract subjects

## What

Make a futures contract a storable subject without a second dossier path.

## Work

- `issuers` gains `subject_class TEXT NOT NULL DEFAULT 'issuer' CHECK (subject_class IN ('issuer','contract'))`, `contract_root TEXT`, `contract_month TEXT`, `contract_first_notice_day TEXT` — via the `addColumns` migration path in `src/db.js`.
- `src/contracts.js`: `contractKey(root, month)` → `GCZ26`, `parseContractKey(key)` → `{ root, month }` or null, `MONTH_CODES` (F G H J K M N Q U V X Z), and validation that root is one of `GC`, `SI`, `HG`.
- `upsertIssuerStub` gains a contract form: `cik = ''`, `sector = 'Futures'`, `industry` = the metal name, zeros for `market_cap`, `float_shares`, `avg_volume`, `price`, `price_5d_ago`.
- Universe refresh and every "the issuers are equities" assumption filters on `subject_class = 'issuer'`: universe listing, price fetches, float fetches, alias refresh.
- Price stages skip contracts rather than attempting a ticker fetch.

## Acceptance

- A contract round-trips through the stub and appears in the issuer listing with `subject_class = 'contract'`.
- `pnpm universe` on a seed with contracts leaves the contract rows untouched.
- A price run over a seed with a contract records no error and no price for it.
- Tests: key round-trip, malformed key, unknown root, stub idempotency, universe filter.
