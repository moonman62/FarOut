# Design direction — measured tape

Status: accepted 2026-12-10. Supersedes the editorial paper direction.

## Idea

Asymmetry is a distance on a clock. The market was blind between the trade and the acceptance stamp; the interface measures that distance. The page is a bright measurement field, not paper and not a terminal.

## Rules

1. No headline, standfirst or page copy. Pages open on data. Counts sit in the header as data.
   A physical quantity is set in mono and grouped, never in dollars: tonnage and lots carry no `$`.
   **One exception, the front door.** Home carries exactly one sentence saying what the desk does,
   set at 30px and capped at 34ch, above the doors. The sentence is the only body copy on the page;
   everything under it is data or a label. Below the fold its three doors and the map take over.
2. The latency axis is the only signature: informed → accepted → now, one per row.
3. Colour is data only: ember for critical tier and lag ≥ 7 days, cobalt for high tier, measured span and tickers, green/red for direction and signed drift, ash for watch/ambient.
4. No cards, radii, shadows or gradients. Hairlines and alignment only.
5. Lowercase labels; sentence case names; no eyebrow labels.
6. Tables over layouts. A split pane is allowed only as content, never app navigation.

## Language

The desk's own coinages are gone from the screen: Ranked, Latest, People, Track record, Company.
Market terms stay and are glossed where they first appear, never in a tooltip — the glossary lives
at `#/how-it-works`. Tiers read `strongest / strong / worth a look / faint`; the ids do not move.

## Tokens

Day: field `#f7f7f4`, ink `#101012`, ash `#6d6d68`, hair `#d9d9d3`, cobalt `#1b32f0`, ember `#ff4d0f`, up `#166b45`, down `#b62d1c`.
Night: field `#0c0c0f`, ink `#ececf0`, ash `#9a9aa0`, hair `#2a2a31`, cobalt `#6e7dff`, ember `#ff6a3a`, up `#66c79a`, down `#ff8a73`.

Type: Instrument Sans (variable, OFL) for text and names; IBM Plex Mono (OFL) for numerals, tickers, counts and times. No serif.

Grid: 1240px max, 30px gutters, left-aligned. Mobile: rows become stacked definitions; axis spans full width; targets ≥ 40px.

## Shell

Header: wordmark (Home), five primary links — Ranked, Latest, Watchlist, Alerts — live filing count, New York clock, day/night toggle. One thin meta line for universe, ingest health, price freshness, as-of and method. Theme applied before paint, day default, persisted.

Footer is the second rank of navigation on every page — filing inbox, track record, how it works, agent API, about — never behind a menu. The front door repeats the whole map below the fold.

## Pages

- **Home (front):** the one sentence, three doors by question (`what ranks today`, `what just became public`, `look up a company`), then the three strongest names with their sourced title and score, then the map. Empty desk keeps the sentence and says how to start the poll.
- **Ranked (front for a regular):** ranked table; company/filing, per-row axis with lag days, tier-coloured AIX with bar, drift. Filters as bare selects and text toggles.
- **Company dossier:** poster treatment of the company (name, AIX, days blind, axis, fields), then evidence table with accession and source, counters, notes.
- **Contract dossier:** the same page for a delivery month. The kicker reads `SIZ26 / COMEX / delivery month`; the fields become delivery month, first notice day, cover with its state, registered, withdrawn, paper interest, then the score fields. Under them a registered-stock table (session, registered, withdrawn) and a notice tape (session, notices, stopped), oldest first, numerals right-aligned. Below that the ordinary evidence table. A cover under three days is ember; `unavailable` is ash. Empty series read `No registered stock` / `No notices`, never a zero. A contract also carries a cohort block: swap dealer and managed money net shares, each against its percentile, and `held` under the observation floor. Cover is a root figure, so both months of a metal read the same and the field says `root`.
- **Signals:** chronological wire grouped by acceptance day, time gutter.
- **Actors, watchlist, alerts, filings, ledger:** tables in the same system; ledger keeps thresholds and health as figures plus a table.
- **Methodology, API, about:** prose with mono code, no headlines beyond functional section titles.

## Copy

Only labels that identify data. Keep tested nouns (`Equal weight`, `Forward paper ledger`, `Success read`, `Ingest health`, `Paper · equal weight`) where present.

## Accessibility

Body contrast ≥ 4.5:1 both themes, visible focus, scoped table headers, `aria-pressed` on toggles, reduced motion, skip link.
