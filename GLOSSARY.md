# Glossary

Terms are normative. Code must use these names.

## On screen

The API and the code keep these words. The screen does not always: a coinage with no meaning outside
this repo is replaced, and a real term is kept and glossed at its first on-screen use. Never in a tooltip.

| Code and API | On screen |
|---|---|
| Tape | Ranked |
| Signals | Latest |
| Actors | People |
| Ledger | Track record |
| Dossier | Company |
| AIX | signal score (AIX) |
| lag | how long it stayed quiet |
| drift | move since public |
| `critical` / `high` / `watch` / `ambient` | strongest / strong / worth a look / faint |

Definitions live at `#/how-it-works`. `docs/DESIGN.md` says how a gloss is placed.

## Terms

| Term | Meaning |
|---|---|
| **Asymmetry** | A state where one party plausibly knows more than the market, or acted on information before it became consensus. |
| **AIX (Asymmetry Index)** | 0–100 issuer-level score of unexploited informed activity. Formula in `docs/SCORING.md`. Not a price forecast. |
| **Signal** | One sourced observation of informed activity or disclosure change, tied to an issuer or a **contract subject**, and optionally an actor. Live: one non-derivative Form 4 transaction, one reported congressional trade row, one threshold structural print, or one threshold physical print. |
| **Options observation** | One OCC report for a symbol and session: call and put volume, per-series open interest and the session's spot when a cached bar exists. Stored before any signal classification. |
| **Float proxy** | The SEC cover-page share count (`dei:EntityCommonStockSharesOutstanding`), cached with a fetched date and refreshed after 30 days. A stand-in for free float, not a true float: unknown stays named, never zero. |
| **Cover state** | How a positioning row's days-to-cover reads: `reported`, `sentinel` (the 999.99 no-ADV print), `no_adv` (zero average volume) or `unavailable` (OCC has no column). Stored beside `days_to_cover`, never inferred from the number alone. |
| **Source mode** | `live` or `demo`; determines which database served a payload. |
| **Success read** | The 60-trading-day ledger verdict against pre-registered thresholds. |
| **Unpriced day** | A ledger date with no usable close; outcomes wait rather than guess. |
| **Actor** | A person or institution whose behaviour carries information: insider, fund, politician, issuer itself (filings), market (positioning). |
| **Actor identity** | One record per stable source identity: a reporting-owner CIK on EDGAR, a bioguide id on House PTRs. The same person is one actor across issuers and sources. |
| **Actor alpha** | 0–1 historical reliability of an actor's signals, derived from hit rate and sample size. |
| **Posterior alpha** | Alpha after shrinkage toward a role prior; the live value used by scoring. |
| **Role prior** | Starting reliability by role before evidence: CEO, CFO, director, 10% owner. |
| **Amendment** | A corrected filing (Form 4/A, or a PTR whose FILINGS field says Amended) that supersedes what it restates; it replaces, never adds, a transaction. |
| **Joint filing** | One accession naming up to ten reporting owners; one shared event, lead owner on the signal, all owners retained. |
| **Row key** | The source-scoped row identity: `(source_id, accession, table, row_index)` for EDGAR, `(source_id, external_id)` for a House row. Never the accession alone. |
| **As-of** | The timestamp at which a payload's prices and scores were true. Shown on every live response. |
| **Lens** | Signal family: `insiders`, `disclosures`, `positioning`, `futures`. |
| **Contract subject** | A futures contract named by exchange root and delivery month, `GC Z26`; what a futures signal hangs off instead of an issuer. Never a ticker. _Avoid_: future ticker, symbol. |
| **Registered stock** | Deliverable tonnage or lots under warrant at one exchange on one date — the physical supply behind a root. Reported per metal, never per month. |
| **Paper interest** | Open contracts stacked against that supply, reported by the cohort report per root. Registered stock is read as a ratio to it, never as a bare count. _Avoid_: OI, volume. |
| **Registered cover** | Registered stock divided by paper interest, in days of what would settle. Small cover means the paper outruns the metal. |
| **Net share** | A category's net position as a percentage of open interest; unitless, so markets of different size compare. |
| **Percentile baseline** | The 90th percentile of a category's own net share over three years. The threshold, measured rather than typed. |
| **Held observation** | A stored report the floor cannot yet judge: under 100 weeks nothing fires, and the inbox counts what was held. |
| **Withdrawal** | Tonnage leaving a depository on the report day; COMEX publishes no cancellation column, so this is its stand-in. |
| **Delivery notice** | A filed intent to deliver against one lot, and the **stop** that accepts it. Mechanism, not a trade. |
| **Stop** | The receiving side of a notice. Notices that stay unmatched are shorts still hunting metal. |
| **First notice day** | The first date a notice may be filed. Physical signs before it are anticipatory; from it, realised. |
| **Direction** | `bullish`, `bearish` or `neutral` reading of a signal. |
| **Strength** | 1–5 materiality of a signal before reliability weighting. |
| **Provenance quality** | 0–1 trust in the source artifact class (primary filing > exchange feed > aggregator > social). |
| **Informed at** | When the actor plausibly decided or knew. |
| **Observed at** | When the source made the activity public — the disclosure. |
| **Lag** | `observed_at − informed_at`. Long lag is the raw material of asymmetry. |
| **Live mode** | The live database fed by the registered sources (EDGAR Form 4, House PTR, FINRA short interest, OCC options, COMEX depository stocks and delivery notices) with real filings. |
| **Paper ledger** | Append-only record of virtual cohorts and paper picks with their outcomes. |
| **Paper portfolio** | The daily top-10 bullish long book and separately reported top-10 bearish short book, equal weight, no compounding or leverage. |
| **Price bar** | One daily close plus adjusted close and corporate-action events for an issuer. |
| **Rejected filing** | A fetched document that failed parsing or validation; kept visible with a reason. A document with no text layer is `needs_ocr`, not rejected. |
| **Age** | `now − observed_at`. Old news decays. |
| **Half-life** | Per-kind decay constant for recency. |
| **Cluster** | Three or more same-direction filings on one issuer within five trading days. A purchase cluster is `cluster_buy`, a sale cluster `cluster_sell`; both are floored at strength 4. |
| **Crowding** | 0–1 how much the information is already public, covered or reflected in price. Penalises the index. Live: inferred from drift and repeat filings, not supplied. |
| **Realized drift** | Direction-signed price move since disclosure. Reduces remaining edge. |
| **Edge remaining** | 0–1 estimate of unexploited move left, from realized drift against an expected move. |
| **Corroboration** | Independent same-direction actors or sources within a 45-day window. Raises confidence and index. |
| **Consensus gap** | −100…100 issuer score: informed bullish conviction minus informed bearish conviction. |
| **Tier** | `critical`, `high`, `watch`, `ambient` — AIX buckets. |
| **Confidence** | 0–1 quality of the evidence base (provenance, corroboration, completeness), separate from AIX. |
| **Dossier** | Full issuer view: signals, components, counters, provenance, notes, brief. |
| **Brief** | Compact agent-facing JSON summary of a dossier with facts, unknowns and provenance. |
| **Cohort** | One live signal opened as a virtual position with a fixed horizon; the unit that calibrates alpha. |
| **Demo mode** | The fixture database and authored signals. |
| **Entry close** | The close of the next trading day after a signal or pick; the ledger's fill price. |
| **Round-trip cost** | One flat 15 bps charged once per position across entry and exit, never 15 bps per side. Deducted from the issuer return at the close; benchmarks carry no cost. |
| **Excess return** | Direction-signed issuer return minus the benchmark return over a horizon. |
| **Filing inbox** | Local list of fetched source documents with parse state and rejection reasons. |
| **Filing poll** | One scheduled pass over the ingest universe's submissions feeds. |
| **Horizon** | Fixed holding period for a cohort or pick: 5 or 20 trading days. |
| **Information coefficient (IC)** | Rank correlation between AIX and forward excess return. |
| **Ingest cursor** | Last successfully processed accession per issuer; bounds catch-up. |
| **Ingest universe** | The committed ~500 liquid tickers plus the watchlist that ingest polls. |
| **Universe refresh** | Resolving the committed ticker file plus the watchlist to CIKs through the official exchange file, with a no-write dry run. |
| **Delisted** | A universe CIK that left the official exchange file. Kept for history; excluded from discovery and price fetches. |
| **Desk note** | Human-authored note with provenance and confidence, attached to an issuer. |
| **Watchlist** | Locally tracked issuers; new signals create alerts. |
| **Adapter** | Module mapping one provider's payloads onto the signal contract. |
| **Methodology version** | Version string of the scoring formula, included in every score. Live is `aix-4`; demo stays `aix-1`. |
