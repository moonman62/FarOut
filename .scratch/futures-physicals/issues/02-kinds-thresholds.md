Status: done
Blocked by: none

# Futures kinds, thresholds and scoring

## What

Declare the lens and its four kinds so a source can emit them and scoring can strength-rank them.

## Work

- `src/config.js`: `LENSES.futures` with label and blurb; four `KINDS` entries (`registered_cover_low`, `registered_withdrawal_surge`, `notice_unstopped`, `notice_queue_build`) all `lens: "futures"`, directions bullish, the spec's half-lives and expected moves.
- Threshold constants with the same names the spec uses, plus `FUTURES_RATIO_TIERS = [1, 1.5, 2, 3, 4]`, `DELIVERY_WINDOW_DAYS = 30`, `REGISTERED_DRAIN_SESSIONS = 10`.
- `deriveStrength` supports `ratio_tiers` for these kinds through the copied `ratio_tiers_json` â€” no new strength model.
- Aggregation: contract rows score on their own AIX and never enter an issuer's components.

## Acceptance

- Descriptor validation accepts a `futures` source with the four kinds and rejects a kind from another lens.
- Each threshold multiple 1 / 1.5 / 2 / 3 / 4 maps to strength 1â€“5 and a value under the first tier does not fire.
- An issuer's AIX is unchanged by seeding a contract signal.
- Tests for tier edges, the below-threshold case and the isolation case.
