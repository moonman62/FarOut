# Review R2 — slice 01
Reviewer: slice-reviewer · Date: 2026-12-14 · Artifact at: working tree, uncommitted (HEAD 9462759) · Played: n/a (agent probe and measurements only, no human playthrough)
**Verdict: fail**

R1's six fails are closed and verified rather than taken on trust. One craft gap remains, in the footer the slice itself added. It is a new finding, not a re-break: R1 measured the map and row controls and did not reach the footer.

## Purpose fit

Holds, and better than R1. `#/` gives the one sentence, three question-shaped doors, the three strongest names, then the map. The reason line now wraps: on a 390 viewport the longest demo title renders as one line, and a 150-character injected title wrapped to 78px tall over four lines with `scrollWidth == clientWidth` and no ellipsis (`white-space: normal; overflow: visible`, `styles.css:462`). Nothing about the ranking reason is hover-only any more. Each row now also prints the sector under the name (`Vistra` → `Utilities`, `GE Vernova` → `Electrical equipment`), which gives the stranger the context n1.1 asked for. The first screen at 390 still carries the sentence (y=256) and all three doors (y=390–477), so a phone lands on the explanation and the ways in before any data.

## Qualities

- **The first screen answers "what is this and where do I start" without a tour** — holds. Sentence, three doors with plain sublines, no dismissable layer. The third door focuses the header search (`home.js:27–35`), the other two land on `#/ranked` and `#/latest`.
- **Every destination reachable in at most one click from the front door and from the footer of any page** — holds now. Home's map carries all ten static destinations and the footer all five **in demo and live**: measured `#/home` in demo gives 10 map links and 5 footer-nav links, `#/ranked` gives 5 footer links, and the not-found page carries 6 footer links (5 reference links plus `Methodology`). Nothing mode-gated is left in either rank.
- **A stranger never meets an unexplained measure; a regular never loses one** — improved. Both the front door and the ranked page head the third column `how long it stayed quiet` and then spell the axis as `informed / accepted / now` (`opportunities.js:54–57,78`; home rows carry the same three words per row via `tape-row.js:21`), so the signature is no longer a bar with no anchors. `signal score` and `move since public` name their columns. Band words are visible under each score. Nothing is lost to a regular: filters, bar, drift and evidence links survive.
- **The desk's own coinages are gone; the market's terms kept and glossed at first use** — holds for the slice's surface. No `Tape`, `Signals`, `Actors`, `Ledger` or `Dossier` in the shell, home or errors; router titles are `Ranked`, `Latest`, `People`, `Track record`, `Company`. `AIX` sits in the footer disclaimer and is 02's to gloss in its slot.
- **The measured-tape grammar holds on the front door** — holds. Computed at 1440 and 390 for `.lede`, `.door`, `.map`, `.sector`, `.table`: `border-radius: 0px`, `box-shadow: none`, transparent backgrounds. Colour stays on data: cobalt tickers, ember critical score, green/red drift, ash labels. No card, no gradient.
- **Nothing is explained in a tooltip** — holds. The row's `title=` now repeats a visible value rather than holding the only copy; the glosses sit in the header slot.

## Non-goals

- **Not a tutorial** — holds. No tour, coach mark, tip bubble or first-run overlay; one sentence, three door sublines, the map.
- **Not a simplified desk** — holds. The ranked page keeps the five lens toggles, tier/direction/sort selects, the full axis, tier-coloured score with bar, drift and evidence. The row extraction moved nothing off the page and the sector is additive.
- **Not a second design language** — holds. No cards, radii, shadows or hero; the sentence is 30px/34ch and `DESIGN.md:13–16` stops the exemption at that line. The map is a hairline grid, the doors a hairline row.
- **Not a rebrand of the API** — holds. `public/api.js` untouched; `/api/v1/opportunities` and `/api/v1/issuers/:t` keep their names; only the `dossier_url` string moved to `#/company/…`.
- **Not a charting surface** — holds. No sparkline and no price chart on the front door; the axis is the only graphic.
- **Not mobile-first** — holds. Desktop base rules, `max-width` queries stack header, rows and map.

## Contract

- `pnpm check` — passes: 809 tests, 0 fail, syntax check clean (the new gloss/sector test included).
- `pnpm ui:probe` — passes: 116 screenshots over 29 routes × 2 themes × 2 widths, no console error, no blank, no overflow. The matrix now includes `#/`, `#/nope`, and alias text guards.
- Layout order — sentence, doors, three names, map. Holds.
- Front door rows (n1.1) — strongest three with sourced title, sector, axis with its words, score and band word, each name to `#/company/…`. Holds.
- Five primary links plus the wordmark as Home — holds: `Home, Ranked, Latest, Watchlist, Alerts`.
- Footer navigation — five reference destinations in the footer nav on every rendered route, including the 404; `#/nope` shows 6 footer links in total (measured).
- Route renames and aliases — all seven retired hashes land on their view (peeked directly: `#/signals`, `#/actors`, `#/issuer/VST`, `#/methodology`, `#/opportunities`, `#/ledger`, `#/actor/pol-raman`), `#/` and `#/home` both render home. No stale canonical hash remains in `public/` or `src/`.
- Done test, probe line — holds: home, every renamed route, every alias, the root and a 404 are all walked at both themes and widths with no console error and no overflow.
- Done test, "the footer carries all five reference destinations on a page that is not home" — holds in demo and live; the 404 carries them too.
- Empty and failed front door — honest: a fresh live db keeps the sentence, doors and map and says "Nothing ranks yet" with the `pnpm ingest` tail; a blocked `/api/v1/opportunities*` gives "Could not load / Failed to fetch / Retry" with the map and footer intact, and no console error.

## Fails

1. n2.1 — the footer's new reference links are 16px tall on a 390 viewport (`How it works` measures 76×16, `About` 32×16, the standalone `Methodology` 69×16, all with only a 4px row gap), against `DESIGN.md:35`'s ≥40px target floor that the same slice now meets for the header (40px), doors (44px), map links (40px) and row ticker/watch (40px).

## Untestable

- First-time human comprehension and whether the doors read as doors; no human playthrough this round.
- Screen-reader output: the axis is `role="img"` with its words `aria-hidden`, so a reader hears "3.0 days between informed and accepted" but not the visible `informed / accepted / now`; and the score's `aria-label` still says the tier id `critical` while the visible band says `strongest`. Not exercised with a reader.
- Real touch at 390; only headless geometry.
- Night-theme appearance beyond text and overflow checks; no vision on this route.
- The empty and failed states are still outside the probe matrix; both were driven by hand as described above.

## Notes, not fails

- Home still has no `h1`; its outline opens at `h2` and the map's `h3`s are its siblings. The ranked page has no headings at all (pre-existing).
- `.axis-cap` is now dead CSS (`styles.css:243`); the app.js comment "Demo mode has no ledger page; hide its link by mode" (`app.js:63`) is stale since no nav item is mode-filtered.
- The footer lists `How it works` and `Methodology` as two names for `#/how-it-works`; correct until slice 03 splits the pages, but a reader sees a duplicate destination today.
