# Data contract and adapters

The shipped fixtures obey the same contract a live adapter must. Fields marked *required* are validated by `scripts/validate-signal.js` and the seeder.

## Signal record

```json
{
  "external_id": "insider:0001234567-26-000042",
  "issuer_ticker": "NVDA",
  "lens": "insiders",
  "kind": "open_market_buy",
  "direction": "bullish",
  "title": "Director open-market purchase, 12,400 sh @ $171.20",
  "detail": "Two-day buy after a 9% drawdown; first director purchase in 14 months.",
  "strength": 4,
  "informed_at": "2026-11-18",
  "observed_at": "2026-11-20",
  "source_kind": "sec_form4",
  "source_ref": "Form 4 — accession 0001234567-26-000042",
  "source_url": "https://www.sec.gov/Archives/edgar/data/1045810/000123456726000042/0001234567-26-000042-index.htm",
  "excerpt": "…acquired 12,400 shares at $171.20…",
  "provenance_quality": 1.0,
  "crowding": 0.18,
  "actor": { "external_id": "actor:j-marchetti", "name": "Julia Marchetti", "kind": "insider", "alpha": 0.71 }
}
```

Required: `external_id`, `issuer_ticker`, `lens`, `kind`, `direction`, `strength` 1–5, `informed_at`, `observed_at`, `source_kind`, `source_ref`, `source_url`, `provenance_quality` 0–1, `crowding` 0–1. `observed_at ≥ informed_at`. Allowed kinds are enumerated in `src/config.js`; unknown kinds are rejected so scores cannot silently drift.

## Lenses and kinds

- `insiders`: `open_market_buy`, `open_market_sell`, `cluster_buy`, `plan_exit`, `option_exercise_hold`
- `disclosures`: `risk_factor_added`, `risk_factor_removed`, `guidance_tone_shift`, `customer_concentration`, `segment_disclosure_shift`, `mdna_hedge_added`
- `positioning`: `short_interest_surge`, `short_interest_drop`, `options_skew_bearish`, `options_skew_bullish`, `unusual_call_volume`

## Source classes and quality

| `source_kind` | Typical quality | Notes |
|---|---|---|
| `sec_form4`, `sec_13f`, `sec_8k`, `sec_10q`, `sec_10k` | 0.95–1.00 | primary filings, permalink required |
| `house_stock_act`, `senate_stock_act` | 0.90 | filing portal link |
| `finra_short_interest` | 0.85 | semi-monthly settlement date |
| `exchange_options_summary` | 0.80 | daily aggregate |
| `aggregator` | 0.60 | must link the primary source too |
| `social` | 0.40 | actor alpha must carry the weight |

## Adapter interface

```js
export const id = "sec-form4";
export const lens = "insiders";
export async function fetchSince(cursor) → { records, nextCursor }
export function toSignal(record) → signal | null   // null = rejected, logs reason
```

Rules:

1. Idempotent on `external_id`; re-runs upsert, never duplicate.
2. Never invent timestamps. Missing `observed_at` = reject.
3. Map only facts; text fields are quotes or neutral summaries, never advice.
4. Set `crowding` in the adapter from coverage/ownership inputs; default 0.5 when unknown and say so in `detail`.
5. Respect provider rate limits; persist `cursor` in `settings`.
6. Dry-run mode prints mapped records without writing.

## Ingest universe

Live ingest is bounded by `data/universe.txt`: a committed, quarterly-refreshed S&P 500 plus Nasdaq-100 membership snapshot with provenance in its header. Tickers are data; CIK is identity after `pnpm universe` resolves them through the official `company_tickers_exchange.json`. The watchlist is folded in even outside the committed file. A name that leaves the exchange file is marked `delisted_at` and kept; `activeUniverse`/`universeForPricing` are the only row sets a discovery or price pass should use, so a delisted symbol never carries a stale close forward. `pnpm universe:dry` validates and reports unmatched names without writing.

## Fixture generation

`scripts/seed.js` uses mulberry32 with seed `0xFAR0UT` (numeric `20261210`). Given the same seed and date anchor it produces the same universe and signals. Price series are random walks anchored to the fixture price with per-issuer volatility. Nothing in the fixtures claims real events; the UI banner and `meta.demo` say so.

## Verifying fixtures

`pnpm test` asserts: known issuer references, `observed_at ≥ informed_at`, kind/lens pairing, bounded strength/quality/crowding, at least one signal per lens, and at least three corroborated clusters.
