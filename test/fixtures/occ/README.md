# OCC options fixtures

Every report here is **synthetic**, shaped from the verified `volume-query` and `series-search`
responses recorded in `docs/research/positioning-data.md`. The percentages are the server's own
per-exchange dims; the quantities, series and strikes are invented to make one branch observable
offline. All reports use session `2026-12-11`, published `2026-12-14`.

`baseline-20-sessions.json` is the shared per-symbol 20-session median history (call median `1,000`,
put median `800`, open interest `100` a side). The test seeds it before any report, so every fixture
compares against the same, strict baseline.

| File | Branch | Expected |
|---|---|---|
| `baseline-20-sessions.json` | Twenty prior sessions for `IBM` and `SPY` | No signal of its own; the baseline only |
| `report-quiet.json` | `3,999` calls against a `1,000` median; `3,199` puts | Zero signals, zero alerts, zero cohorts |
| `report-threshold.json` | Exactly 4× calls and 8× puts with rising open interest; neutral skew | Both volume sides fire at ratio 4 and 8; only the strength-4 put alerts through the gate |
| `report-thin-oi.json` | 6× calls with one live put contract | Volume only; every row and the inbox say why skew is unavailable |
| `report-etf.json` | `SPY` at an ETF-scale spot (`600`) with a balanced near-money book | The ETF keeps its own ticker and identity; skew stays neutral |

These names deliberately do not reuse the 06 history files (`history-10-cold-start.json`,
`history-20-null-spot.json`); those stay as they were.

## Attribution and terms

Options market data is OCC's. Attribution: **OCC, Market Data Reports, via
`https://marketdata.theocc.com/volume-query` and `https://marketdata.theocc.com/series-search`**
(<https://www.theocc.com/market-data/market-data-reports>). The host is free and keyless; the formal
free/paid line and redistribution terms sit behind Cloudflare and were unread, so treat the use as
personal, non-commercial until confirmed. The fixtures are synthetic and are not a redistribution of
an OCC file.
