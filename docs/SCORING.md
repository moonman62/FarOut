# Scoring model — v1

All constants live in `src/config.js` and are exported with the methodology version `aix-1`. Scores are deterministic given rows and `now`. Bounds are clamped.

The model answers one question: **how much credible, still-unexploited asymmetry exists in this issuer right now?**

## Per-signal quality

```
reliability   = 0.35 + 0.65 × actor.alpha          (actor-backed signals)
              = 0.55                               (structural: filings, positioning)
quality       = (strength / 5) × provenance_quality × reliability
Lag value     = clamp(ln(1 + lag_days) / ln(61), 0, 1)      // saturates at 60d
Recency       = 0.5 ^ (age_days / half_life[kind])
Signal weight = quality × Recency × (0.80 + 0.20 × LagValue)
```

Half-lives (days): insider open-market 21, 13F 30, congressional 14, filing diff 45, positioning 10. Short half-life means the finding is perishable.

## Per-signal edge

```
expected move by kind: insider buy/sell 6%, 13F 5%, congressional 4%, filing 5%, positioning 7%
realized      = direction_sign × (price_now / price_at_disclosure − 1)
edge_remaining = clamp(1 − realized / expected, 0, 1)
```

A signal that already moved in its direction keeps less edge. Counter-direction drift raises it.

## Issuer aggregation

1. Bucket signals into bullish and bearish by direction; take the dominant bucket. Neutral signals contribute corroboration only.
2. Take its top 3 weights, sum → `conviction_raw`.
3. `corroboration_bonus = 0.12 × min(3, max(0, distinct_same_direction_actors − 1))`.
4. `freshness = 0.5 ^ (age_days_of_newest_signal / 14)`.
5. `crowding = weighted mean of signal crowding, 0–1`.
6. `edge = weighted mean of edge_remaining` (default 0.5 from neutral side).
7. `raw = conviction_raw × (1 + corroboration_bonus) × 100 / 2.2`
8. `aix = round(100 × tanh(raw / 2.4) × (0.40 + 0.60 × (1 − crowding)) × (0.45 + 0.55 × edge) × (0.75 + 0.25 × freshness))`

Clamp to 0–100. Tiers: `critical ≥ 72`, `high ≥ 58`, `watch ≥ 42`, else `ambient`.

`confidence` (separate): `0.5 × mean_provenance + 0.3 × min(1, corroborating_actors/3) + 0.2 × lens_completeness`.

## Consensus gap

`gap = 100 × tanh((bullish_quality_sum − bearish_quality_sum) / 2)`. Positive means informed money leans bullish against consensus.

## Reasons

Every issuer score emits human strings sourced from its components, e.g. `3 independent insiders bought within 18 days`, `disclosure lag 34d, above issuer median`, `price already +11.2% since first disclosure`. Reasons are evidence, not advice.

## Deliberate properties

- **Bounded:** tanh means no runaway scores from many weak signals.
- **Monotone:** more strength, reliability, corroboration or freshness never lowers AIX; more crowding or realized drift never raises it.
- **Transparent:** every multiplier is reported under `components`.
- **Versioned:** `aix-1` travels with each payload; rank shifts after a model change are explainable.

## Known limits

- Actor alpha is seeded history, not a live track record.
- Expected-move constants are coarse and not sector-adjusted.
- Crowding is assigned per signal by the adapter/fixtures, not measured from coverage feeds.
- No correlation clustering: three funds holding the same name count as three actors.
- Scores are comparative within the universe; not comparable across markets.
