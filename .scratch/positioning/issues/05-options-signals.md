# 05: Options signals

**What to build:** Unusual call/put volume against the 20-day median with rising open interest and a 500-contract floor, plus a skew proxy from open interest by moneyness against spot when coverage is sufficient.

**Blocked by:** 04, 03

**Status:** resolved

- [x] Volume signals require 4× median, rising OI and the contract floor.
- [x] Put and call directions map to the right kinds.
- [x] Skew classifies bullish/bearish from the moneyness OI ratio when coverage suffices.
- [x] Thin coverage emits volume only and says skew unavailable.
- [x] Ratios persist on the signal; reruns do not duplicate.

## Comments

Classification lives in `src/options-signals.js`, pure over the parsed report and the prior sessions
`occPriorSessions` reads newest-first from `occ_observations`. The 20-session median is per side and
read strictly before the report day, so a rerun compares the same history. Cold start is a hard
gate: fewer than twenty prior sessions emits nothing at all, even when the skew could be read,
because no multiple is meaningful yet and the inbox note says how many sessions are missing.

Volume needs 4× the side median, open interest above the prior session and 500 contracts. Calls map
to `unusual_call_volume`/bullish and puts to `unusual_put_volume`/bearish. Skew is the put/call open
interest ratio inside ±10% of spot, excluding series inside two days of expiry, and needs two live
contracts and twenty open contracts on each side; a ratio inside ±10% of one is neutral. A missing
spot or thinner coverage leaves the day volume-only, and the reason is on the inbox note and every
signal detail. A volume signal and a skew signal can both land on one day.

Every row carries the accession and side key (`<symbol>-<report-date>|C`, `|P` or `|SKEW`), the report
session as both `observed_at` and `informed_at`, the publication day as `publication_date` and the
session as `settlement_date`. `sourceFields` copies the descriptor and its `ratio_tiers`; strength
derives from the ratio exactly as the FINRA rows do. A rerun upserts the same key, so the signals
table stays one row per side. Proven in `test/options-signals.test.js`. The watchlist/alerts and
cohort gate stays ticket 06.
