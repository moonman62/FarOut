# FINRA short-interest fixtures

Every row here is **synthetic**. The shape is the verified live `consolidatedShortInterest` field set
from `docs/research/positioning-data.md`; the symbols, positions, floats and flags are invented so a
branch is stable offline. The two cycles use the official Rule 4560 dates: settlement
`2026-11-13` with publication `2026-11-24` (the retained prior denominator), and settlement
`2026-11-30` with publication `2026-12-09` (the case cycle).

`prior-base.csv` is the shared prior cycle. `test/positioning-fixtures.test.js` stores it first so the
current cycle has real retained bytes to compare against, then drives each case through intake, the
signal store, the corroboration gate and the ledger. Nothing here touches the network.

| File | Branch | Expected |
|---|---|---|
| `prior-base.csv` | Retained prior cycle for every fixture symbol | No signal of its own (nothing precedes it) |
| `cycle-quiet.csv` | 19.99% change on `BRKB`; 30% but 1.99 days-to-cover on `SPY` | Zero signals, zero alerts, zero cohorts |
| `cycle-threshold.csv` | Exactly 20%, exactly 0.5% of float, exactly 2 days-to-cover on `BRKB`; 160% on `SPY` | Both fire at ratio 1 and 8; `SPY` reaches strength 5 and alerts only through the gate |
| `cycle-sentinel.csv` | `999.99` days-to-cover and zero average volume | Fires; the sentinel is carried and named, never clamped |
| `cycle-class-share.csv` | Flattened `BRKA`/`BRKB`, a `BRKC` outsider and a non-universe `BRK` row | Both `BRKA` and `BRKB` map to `BRK-B` and fire; `BRKC` maps to `BRK-C` and fires; `BRK` emits nothing |
| `cycle-etf.csv` | ETF lookalike `BRKW`, `SPY`, and a quiet `QQQ` | Each ETF fires on its own identity; `QQQ` stays quiet |
| `cycle-revision.csv` | `revisionFlag: R` with `stockSplitFlag: S` | Fires; both flags are carried and the position is left as reported |

The universe and float denominators live in the test, not the CSV, because they are the desk's state
rather than the publisher's document.

## Attribution and terms

Short-interest data is FINRA's. Attribution: **U.S. FINRA, Equity Short Interest, via
`https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest`.** FINRA's Website Terms
allow "your own non-commercial personal or professional use"; the API and async file route are the
intended automation path, so a local personal desk is judgement, not a documented safe harbour. The
fixtures are synthetic and are not a redistribution of a FINRA file. Read the current terms before
commercial use: <https://www.finra.org/terms-of-use>.
