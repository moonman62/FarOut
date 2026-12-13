# Scoring model

Two versions exist. **Live mode uses `aix-4`.** The demo fixture database keeps `aix-1` so the authored signals stay reproducible. Scores are never compared across versions.

## AIX-4 (live, current)

AIX-4 keeps the AIX-2 insider model and the AIX-3 congressional model and adds the structural positioning lens, through the same descriptor path: a positioning source declares `strength_model: "ratio_tiers"`, its own ascending `ratio_tiers` edges, a short half-life and `corroborated_or_high`. `ratio` is the threshold multiple (FINRA: change divided by its 20% threshold; options: volume against its 20-day median); each edge reached adds a strength tier, an unknown ratio holds the midpoint 3, and the scorer reads only the row. Every multiplier is reported in `components` and every payload carries `methodology_version: "aix-4"`.

Each descriptor owns its own edges, so they differ by data: short interest declares `[1.5, 2, 3, 4]`, in units of its statutory 20% threshold, and the options descriptor declares `[4, 6, 8, 12]` against its 20-day median, with an 8-day half-life and 7% expected move. The options kinds are deliberately absent from the live kind table, so the descriptor is also the only source of their decay and expected move.

A positioning row is index-eligible alone but reaches a book only through `corroborated_or_high`: a same-direction second lens inside the 45-day corroboration window, or AIX ≥ 72. A lone structural print is therefore visible and scored without owning a book slot. Cohorts still open either way. Alerts are watchlist-only, need a threshold row at derived strength 4–5, and fire only after this same book gate; they are keyed by issuer and publication day, so both sides of one report share one alert. The signals themselves are ticket 05's; ticket 04 stores the parsed OCC aggregate and wires this model.

## AIX-3 (inherited)

AIX-3 keeps the AIX-2 insider model (derived value strength, inferred crowding, learned alpha, the unpriced gate) and adds descriptor-driven congressional scoring. A source's descriptor declares `strength_model`, `half_life`, `relationship_discount` and, for the band model, its band cap, unknown base and tier edges. Scoring reads those fields off the row; it never branches on a source id. Every multiplier is reported in `components` and every payload carries `methodology_version: "aix-3"`.

### Congressional strength

A PTR carries a coarse reported amount range, not a value. The midpoint of that range runs through the value tiers, base 1–5, and clamps at the descriptor's cap (4): a band is never as certain as a filing-exact value. **Committee fit adds one tier, to a maximum of 5.** An unknown band holds the descriptor's unknown base (3) rather than the bottom tier; an exact printed amount is its own midpoint.

Fit is a join done at score time: the actor's official `member_committees` assignments against the sector's committee jurisdictions (`SECTOR_COMMITTEES`). Only Energy & Commerce, Financial Services, Armed Services, Agriculture, Ways & Means and the commerce/infrastructure committee count. A trade with no fit stays in history and the feed and is excluded from AIX. An unresolved filer is never a fit and stays out of AIX in every case.

### Relationship discount

A spouse or dependent-child row keeps the member as actor but multiplies the posterior alpha by the descriptor's `relationship_discount` (0.8 for the House source). Self and joint rows take no discount. `components` reports `relationship`, `relationship_discount`, `alpha_before_relationship` and the discounted `alpha`, and the reason names the discount.

### Lateness

The statutory due date is the earlier of 30 days after notification and 45 days after the trade (5 U.S.C. § 13105(l)). Every filing after the due date is flagged `timeliness: "late"` and reports `late`, `due_date` and the days late. A filing more than 45 days after the trade additionally emits a separate `late_disclosure` signal of its own, with its own half-life (14d) and expected move (3%), so the disclosure failure scores on its own rather than inflating the trade.

### Decay

The descriptor's `half_life` sets decay for the source's kinds unless the kind table names an explicit entry (the late kind does). Expected move likewise comes from the kind table when present, else the descriptor's `expected_move`. A demo `aix-1` score still uses only the kind table.

### Strength, derived not supplied

Base 1–5 by transaction value: `< $50k` 1, `$50k–$150k` 2, `$150k–$500k` 3, `$500k–$2M` 4, `> $2M` 5. Then `+1` for an open-market purchase by CEO, CFO or 10% owner; `−1` for any sale; `−1` for a flagged 10b5-1 sale; `+1` when at least three same-direction filings hit the issuer within five trading days. Clamp 1–5. Every derived cluster is floored at 4; a purchase cluster takes kind `cluster_buy`, a sale cluster `cluster_sell`.

The value is the split-invariant transaction value (`shares × reported price`). When the transaction price is unreported the store values the trade at the transaction day's cached close and sets `price_fallback`; when no value can be established at all the strength holds the midpoint 3 rather than the bottom tier, and `value_source` says `unknown`. Strength is derived again at score time, so a stored figure is only a cache.

### Crowding, inferred

```
crowding = clamp(0.10 + 0.45 × min(1, realized / expected) + 0.10 × max(0, same_direction_filings_30d − 1), 0.05, 0.95)
```

No coverage feed is assumed. A move already made and a crowded tape both raise it.

### Actor alpha, learned

```
posterior = (n × empirical + 20 × role_prior) / (n + 20)
empirical = direction-signed 20-day cohort hit rate for that actor
role_prior = CEO .65, CFO .55, director .50, 10% owner .60
```

Usable at `n ≥ 5`; clamp 0.15–0.90. Before five cohorts the posterior is the prior with a shrinking influence.

### Calibration before go-live

The twelve-month backfill (`pnpm backfill`) records per-role hit evidence into `calibration_evidence` and exposes it with `pnpm backfill:report` and `GET /api/v1/calibration`. It walks both EDGAR Form 4 history and House PTR history through the source's pre-store `price` hook and marks every row `calibration = 1`; the nightly price pass skips those rows. A hit is a backfilled P/S row whose direction-signed issuer return over 20 trading days, entered at the next close, is positive; a row without an entry or exit stays pending and an absent bar stays an explicit unpriced expectation. The report pairs the empirical rate with the ADR-0007 prior and the shrunk posterior, and flags a role usable only at five or more rows. Calibration writes no cohort or pick, so the forward ledger still starts empty. Survivorship, amendment, schema, House identity/scan and provider biases are in `operator_notes`.

### Decay and expected moves

Half-lives: `open_market_buy` 21d, `open_market_sell` 24d, `cluster_buy` 18d, `cluster_sell` 18d, `plan_exit` 24d. Expected moves: purchases 5%, sales 4% (a sale cluster included).

The aggregation, corroboration, confidence and tier formulas are unchanged from AIX-1 below, except that crowding and alpha arrive from the definitions above.

### Paper ledger cost

The ledger charges one flat 15 bps round-trip cost per position, applied once across entry and exit:
`net = direction_sign × (exit / entry − 1) − 0.0015`. It is **not** 15 bps on each side, so a
position that enters and exits flat returns exactly −0.15% before benchmarks; the benchmark legs
carry no cost. `LEDGER.costRate` is the single constant and every cohort and pick stores the rate it
opened under.

### Live additions

- Every payload carries `source: "live"` and `as_of`.
- A signal with no usable price at disclosure enters history but not the index until priced. A usable price is the reported transaction price or a cached close the store recorded (with `price_fallback`); a zero price with no resolved close is unpriced. An unpriced signal weighs nothing, is not counted as a corroborating filing, and is reported in `unpriced_count`.
- Drift compares today's close with the disclosure price after any split since disclosure, so a corporate action cannot fake or erase drift.
- Amendments recompute the affected signal; the superseded row is retained with `superseded_by`.
- Congressional rows carry `committee_fit`, `relationship`, `amount_low`, `amount_high`, `notification_date` and the descriptor's scoring fields. Fit is persisted at store time and re-derived at score time, so a committee change lands without a re-ingest; surfaces read the derived fit, never the stored column.
- `priced` and `in_index` are separate facts. A non-fit, unresolved or unpriced congressional row is in history but weighs nothing; `in_index` is false and the reasons name which gate held it. The issuer score counts `unpriced_count`, `non_fit_count` and `unresolved_count` apart, and only a missing price is called unpriced.

---

## AIX-1 (fixtures, retained)


## AIX-1 per-signal quality

All AIX-1 constants live in `src/config.js` and are exported with the methodology version `aix-1`. Scores are deterministic given rows and `now`. Bounds are clamped.

The model answers one question: **how much credible, still-unexploited asymmetry exists in this issuer right now?**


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
