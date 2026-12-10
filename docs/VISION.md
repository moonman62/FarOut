# FarOut — the asymmetry desk

## The claim

Most trading tools compete on the same question: *what did the price do?* Charts, indicators, moving averages, pattern scanners. They compress the market into shapes and call it an edge.

FarOut competes on a different question: **who knew what before the market did — and does the market know yet?**

Prices are the last place information shows up. Between an informed actor's decision and the crowd's repricing there is a window: a disclosure lag, a filing nobody read, an options book quietly leaning one way. That window is the product. We call it *asymmetry*.

## Who this is for

1. **Discretionary traders and small funds** who want a ranked, sourced shortlist of situations where informed money is active and consensus has not caught up.
2. **AI agents** that need a machine-readable, provenance-rich substrate for research and briefings rather than a wall of indicators.

Both use the same data and the same scoring. The web UI is not a translation layer over a different model; it renders the agent API.

## Jobs to be done

- "Show me issuers where credible insiders are buying and the stock has *not* run yet."
- "From the filing a company updated this week, what did management quietly change?"
- "Where is informed money positioned against the public narrative?"
- "Give my agent a dossier it can reason over, with sources and explicit unknowns."
- "Warn me the moment one of my names gets a new high-reliability signal."

## Principles

1. **Provenance over prediction.** Every claim links to a source artifact, a filing, a named actor and a timestamp. No unsourced score.
2. **Asymmetry decays.** Information has a half-life. A signal that is three weeks old and already moved 10% is history, not edge. Decay and realized drift are first-class.
3. **Explainable before clever.** The index is a documented formula with visible components, not a model you have to trust.
4. **Absence is data.** Missing lenses, thin corroboration and stale sources lower confidence and are shown, not hidden.
5. **Agent parity.** Every human-facing datum is reachable from the API, and every API response has a human equivalent.
6. **Local first.** Runs on a laptop with no cloud account; the whole demo works offline after install.

## The three lenses

- **Informed holders** — insider open-market buys, 13F conviction changes, congressional trades on committee-relevant names.
- **Disclosure texture** — what changed between filings: risk factors, guidance language, customer concentration, segment disclosure.
- **Positioning** — short interest surges, options skew flips, unusual call/put volume.

Cross-lens corroboration is the strongest state in the system: independent, differently-motivated actors pointing the same way.

## Non-goals (v0.1)

- Order execution or brokerage connectivity.
- A technical-analysis charting suite (one small sparkline per issuer is enough).
- Intraday tick data and real-time streaming.
- Portfolio accounting, P&L, tax lots.
- Predictive ML. Everything is deterministic and auditable; a learned ranker can come later.

## Demo data

The build ships a synthetic universe over real US tickers and real SEC form identifiers. Fixtures are generated deterministically and labelled as demo data in the UI and every API response. Adapters for live providers are specified in `docs/DATA.md`; nothing in the scoring model assumes the fixtures.

## What "working" means

`pnpm seed && pnpm start` gives a browsable desk at `http://127.0.0.1:8787`, a documented JSON API with an API key, a copyable agent brief per issuer, and a test suite covering scoring invariants, API contracts and seed integrity.
