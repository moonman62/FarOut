# Glossary

Terms are normative. Code must use these names.

| Term | Meaning |
|---|---|
| **Asymmetry** | A state where one party plausibly knows more than the market, or acted on information before it became consensus. |
| **AIX (Asymmetry Index)** | 0–100 issuer-level score of unexploited informed activity. Formula in `docs/SCORING.md`. Not a price forecast. |
| **Signal** | One sourced observation of informed activity or disclosure change, tied to an issuer and optionally an actor. |
| **Actor** | A person or institution whose behaviour carries information: insider, fund, politician, issuer itself (filings), market (positioning). |
| **Actor alpha** | 0–1 historical reliability of an actor's signals, derived from hit rate and sample size. |
| **Lens** | Signal family: `insiders`, `disclosures`, `positioning`. |
| **Direction** | `bullish`, `bearish` or `neutral` reading of a signal. |
| **Strength** | 1–5 materiality of a signal before reliability weighting. |
| **Provenance quality** | 0–1 trust in the source artifact class (primary filing > exchange feed > aggregator > social). |
| **Informed at** | When the actor plausibly decided or knew. |
| **Observed at** | When the source made the activity public — the disclosure. |
| **Lag** | `observed_at − informed_at`. Long lag is the raw material of asymmetry. |
| **Age** | `now − observed_at`. Old news decays. |
| **Half-life** | Per-kind decay constant for recency. |
| **Crowding** | 0–1 how much the information is already public, covered or reflected in price. Penalises the index. |
| **Realized drift** | Direction-signed price move since disclosure. Reduces remaining edge. |
| **Edge remaining** | 0–1 estimate of unexploited move left, from realized drift against an expected move. |
| **Corroboration** | Independent same-direction actors or sources within a 45-day window. Raises confidence and index. |
| **Consensus gap** | −100…100 issuer score: informed bullish conviction minus informed bearish conviction. |
| **Tier** | `critical`, `high`, `watch`, `ambient` — AIX buckets. |
| **Confidence** | 0–1 quality of the evidence base (provenance, corroboration, completeness), separate from AIX. |
| **Dossier** | Full issuer view: signals, components, counters, provenance, notes, brief. |
| **Brief** | Compact agent-facing JSON summary of a dossier with facts, unknowns and provenance. |
| **Desk note** | Human-authored note with provenance and confidence, attached to an issuer. |
| **Watchlist** | Locally tracked issuers; new signals create alerts. |
| **Adapter** | Module mapping one provider's payloads onto the signal contract. |
| **Methodology version** | Version string of the scoring formula, included in every score. |
