Status: ready-for-agent

# Open interest and the cohort report

## Purpose

The futures lens can see what is physically there but not how much paper stands against it. Every
cover and queue read is mute for want of a denominator. This spec supplies the denominator from the
one free, statutory source of it — CFTC's Commitments of Traders — and adds the cohort side of the
same market: who is long and who is short, normalised by open interest.

It also corrects a denominator mistake already in the tree. COT reports a market, not a delivery
month, and registered stock is likewise reported per metal. Cover therefore belongs to the **root**;
the per-contract cover shipped in `futures-physicals` divides a metal-wide number by a number that
does not exist.

## Non-goals

- No financial futures, no TFF report, no legacy commercial/non-commercial aggregate. Metals only.
- No trader-level data (the COT is a census of categories, not a filing).
- No book slot on the cohort kinds alone: they are index-eligible, and a book needs a same-direction
  futures print or AIX 72.
- No intra-week cadence. The report is weekly and the lag is the point.

## Subject and measurement level

Open interest and cohort positions are properties of a **root** (`GC`, `SI`, `HG`), not of a contract
month. A root has one OI series and one cohort observation per report. Contract months keep their
registered stock and their notice tape.

Cover moves to the root: `registered stock for the root / open interest for the root`, both summed
across the tracked months for the stock side and taken from the report for the paper side. The
`registered_cover_low` kind fires at most once per root per day and hangs off the **front** contract of
that root, because that is the month a squeeze trades.

## Source

One source, `cftc-cot`, behind the ordinary contract and intake seam.

- Publication: Friday 15:30 ET, as of the preceding Tuesday.
- URL: `https://www.cftc.gov/files/dea/history/fut_disagg_txt_<year>.zip`, a yearly text archive whose
  rows are every market for every Tuesday of that year. The zip holds one `.txt`.
- Markets are matched on the exchange's exact names, case-insensitively:
  `GOLD - COMMODITY EXCHANGE INC.`, `SILVER - COMMODITY EXCHANGE INC.`, `COPPER- #1 - COMMODITY EXCHANGE INC.`
- Rows carry `Open_Interest_All`, `Prod_Merc_Positions_Long_All`/`Short_All`,
  `Swap_Positions_Long_All`/`Short_All`, `M_Money_Positions_Long_All`/`Short_All`,
  `Contract_Units` and `Report_Date_as_YYYY-MM-DD`.
- `cadence: weekly`, `lag_kind: periodic`, `provenance_floor 0.95`, `reliability_discount 0.25`.

The archive is fetched once per publication day and parsed for the whole year to date. Rows already
stored are skipped on `(root, report_date)`, so a rerun costs one request and no rows.

## Storage before classification

- `cot_observation(root, report_date, category, long, short, oi, units, PRIMARY KEY(root, report_date, category))`
  with `category` in `prod_merc`, `swap`, `m_money`. Report-wide figures only; the "old"/"other"
  column groups are ignored.
- `metal_open_interest(root, d, oi, PRIMARY KEY(root, d))`.

Both are written before any classification and rebuild into signals.

## Kinds and thresholds

| Kind | Direction | Half-life | Expected | Fires when |
|---|---|---|---|---|
| `dealer_net_short_extreme` | bullish | 14 | 0.07 | swap dealer net short share ≥ 90th percentile of three years |
| `managed_money_net_long_extreme` | bullish | 14 | 0.06 | managed money net long share ≥ 90th percentile of three years |
| `open_interest_surge` | bullish | 10 | 0.06 | open interest up 12% on four weeks back, on a base of at least 20,000 contracts |

The surge threshold is measured, not typed: over 45 four-week changes per market in the 2026 archive the 90th percentile runs 7.1–11.9%, the 95th 8.6–14.3% and the maximum 13–19%, so 12% sits near p95 and fires a handful of times a year. The 20,000 base is the smallest open interest the three markets have traded in that sample (96,932).

Net share is `|net| / oi` in percent. A kind needs 100 weekly observations of its own before it can
fire; under that the observation stores and no signal is emitted, and the inbox note counts the
suppressed rows. Percentiles are computed over the same category's trailing three years of stored
observations, so the threshold is empirical rather than typed.

## Dates

`informed_at` is the report's as-of Tuesday, `observed_at` the Friday publication instant in New York
converted once at the wire, both taken from the CFTC release calendar rather than from `now`.

## Gate

`corroborated_or_high`, unchanged. Index-eligible alone, book needs a same-direction second lens or
AIX 72.

## Rewriting cover

`registered_cover_low` keeps its kind, its threshold and its anticipatory tag, and changes denominator:
root registered stock over root open interest, fired on the front contract, once per root per day. A
root with no OI stores its registered series and emits nothing. `contract_open_interest` is retired in
favour of `metal_open_interest`; `contractFacts` reports the root's cover.

## Surfaces

No new route. The contract dossier's paper interest and cover come from the root series. A root with
no OI shows `unavailable` in both. The observation itself is visible through the existing inbox and
source health.

## Health and recon

`pnpm cot:probe` fetches the current archive, parses it, and prints, per tracked market: report date,
open interest, each category's net and net share, and whether each kind would fire. Read-only.

`pnpm doctor` gains: markets seen last report, markets with no observation in 10 days, and a contract
with a cover state of `reported` but no OI row.

## Acceptance

1. The source registers, validates and appears in source health.
2. A captured week of the real archive parses to three markets with their categories, units and OI.
3. A report older than the last stored one stores nothing new.
4. Under 100 observations a kind stores and emits nothing, and the note says how many were held.
5. At the 90th percentile a kind fires with strength from its ratio tiers.
6. Cover on a root with OI is reported; a root without OI is `unavailable`.
7. `pnpm cot:probe` prints a full market table and writes nothing.
8. `pnpm check` green, including the root-level cover tests.

## Open residuals

- Percentiles need three years of stored history before anything fires; the weekly nightly fills that
  only over time, so the first signals are months away without a backfill. A calibration backfill from
  the yearly archive is the obvious second ticket.
- Contract units differ per metal (troy ounces, short tons); net shares are unitless, so the kinds are
  comparable, but the observation stores units so a reader is never guessing.
