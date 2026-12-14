# Review R1 — slice 01
Reviewer: slice-reviewer · Date: 2026-12-14 · Artifact at: working tree, uncommitted (HEAD 9462759) · Played: n/a (agent probe and measurements only, no human playthrough)
**Verdict: fail**

## Purpose fit

The ask happens. Landing on `#/` gives the one sentence ("FarOut ranks companies by what insiders, funds and exchange records reveal before the price catches up" — `home.js:10`), then three question-shaped doors, then the three strongest names as the live tape ranks them (META 92 / LFTO 92 / HAS 91, band `strongest`), then the map. No tour, no overlay, no concept to learn first. At 390 the sentence sits at y=274 and the doors at y=408, so a phone screen shows both. The one blemish is the reason line: the top row's sourced title is 467px wide in a 346px slot at 1440 and a 283px slot at 390 (`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`, `styles.css:252`), so "Cleo Fields reports a purchase of Meta Platforms, Inc. - Class A Common Stock" ends in an ellipsis and the full value exists only in a `title` attribute — on a phone a stranger loses part of the reason the row ranks. The two shorter titles fit. Not enough on its own to fail purpose, but it cuts against "understand why it ranks".

## Qualities

- **The first screen answers "what is this and where do I start" without a tour** — holds. `#/home` at 1440 and 390: sentence, then doors `what ranks today` / `what just became public` / `look up a company`, each with a plain subline; no dismissable layer. The third door focuses the header search (`home.js:27–35`) and the other two resolve to `#/ranked` and `#/latest`.
- **Every destination reachable in at most one click from the front door and from the footer of any page** — breaks in two ways, both on n2.1: in demo the footer carries four links and the home map nine, with Track record in neither (`ui.js:314–320,323`; `home.js:20,41`), and the not-found page has no footer at all (`app.js:278–285`). Live, home's map carries all ten static destinations and the footer all five.
- **A stranger never meets an unexplained measure; a regular never loses one** — partly, and mostly 02's. On the slice's own page the score is headed `signal score` and the band word is visible, but the home table's axis column has no `informed / accepted / now` words (only the ranked page's `axisHead` has them, `opportunities.js:54–57,78`); the axis on the front door is a bar with no verbal anchors. The ranked page stacks `days quiet` over a cap that still reads `days public` (fail 4). Nothing is lost to a regular: filters, bar, drift and evidence links survive.
- **The desk's own coinages are gone; the market's terms kept and glossed at first use** — holds for everything slice 01 owns. No `Tape`, `Signals`, `Actors`, `Ledger` or `Dossier` appears in the shell or on home; the router titles are `Ranked`, `Latest`, `People`, `Track record`, `Company` (`app.js:218–232`). `AIX` survives only in the footer disclaimer and it is 02's to gloss; the footer still says `Methodology` beside `How it works`, which is 02 and 03's split.
- **The measured-tape grammar holds on the front door: no cards, no radii, colour is data** — holds. Computed at 1440 and 390 for `.lede`, `.door`, `.map`, `.table`, `.tape`: `border-radius: 0px`, `box-shadow: none`, transparent backgrounds. The only colour on home is cobalt on tickers/links, ember on the critical score and down arrows, ash labels; the map's top edge is one hairline.
- **Nothing is explained in a tooltip** — holds. `title=` on a row carries the truncated value, not a definition; the glosses that exist sit in the header slot.

## Non-goals

- **Not a tutorial** — holds. No tour, coach marks, tip bubbles or first-run overlay; one sentence, three door sublines, and the map.
- **Not a simplified desk** — holds. `#/ranked` keeps the five lens toggles, tier/direction/sort selects, the full axis with `informed / accepted / now`, tier-coloured score with bar, drift, and the evidence links. The extraction to `tape-row.js` moved nothing off the page.
- **Not a second design language** — holds. No cards, radii, shadows, gradient or hero; the sentence is 30px/34ch and the `DESIGN.md` amendment stops the exemption at exactly that line (diff to `docs/DESIGN.md:13–16`). The map is a bare three-column grid, the doors a hairline row.
- **Not a rebrand of the API** — holds. `public/api.js` is untouched; `/api/v1/opportunities`, `/api/v1/issuers/:t` and friends keep their names and shapes; only `repo.js`'s `dossier_url` string moved to `#/company/…`.
- **Not a charting surface** — holds. No sparkline, no price chart on the front door; the only graphic is the existing latency axis.
- **Not mobile-first** — holds. Base rules are desktop; `@media (max-width: 1180/860px)` stacks the header, rows and map.

## Contract

- `pnpm check` — passes: 808 tests, 0 fail, syntax check clean.
- `pnpm ui:probe` — passes: 108 screenshots over 27 routes × 2 themes × 2 widths, no console error, no blank page, no overflow.
- `scripts/mock-check.mjs intent/SLICES/01/MOCK/b.html` — ok at 1440 and 390.
- Layout order — sentence, doors, three names, map. Holds.
- Front door rows (n1.1) — strongest three with sourced title, axis, score and band word, each name linking to `#/company/…`. Holds except the missing sector (fail 3).
- Five primary links plus the wordmark as Home — holds: `Home, Ranked, Latest, Watchlist, Alerts` in `NAV` (`app.js:30–36`), wordmark at `#/home`.
- Footer navigation — fails in demo and on the not-found page (fails 1–2); live and on every rendered route it carries Filing inbox, Track record, How it works, Agent API, About.
- Route renames and aliases — all present and landing: `#/` and `#/home` → home (`aliases: [[]]`), `#/opportunities`, `#/signals`, `#/issuer/VST`, `#/actors`, `#/actor/pol-raman`, `#/ledger`, `#/methodology` all render their target view (checked by peek and probe). No stale `#/opportunit…` string survives in `public/` or `src/`.
- Done test, "no console error and no overflow" — holds. "`#/opportunities` lands on the ranked list" — holds; the ranked filters and rows render.
- Done test, "the footer carries all five reference destinations on a page that is not home" — false in the probe's own demo environment, where it carries four.
- Surface rows — home, header and alias table delivered; footer not on every page (fail 1); probe coverage (fail 6).

## Fails

1. n2.1 — the not-found branch mounts `content` without `footer(meta)` (`app.js:278–285`), so `#/nope` renders exactly 0 footer links (measured) while the header survives, against "footer … on every page" and the Done test's non-home footer line.
2. n2.1 — demo mode filters `track-record` out of the footer and out of the home map (`ui.js:314–320,323`, `home.js:20,41`), giving 4 footer links and 9 map links although `#/track-record` renders a real explanatory demo page, so Track record is one click from neither rank.
3. n1.1 — the row renders ticker, name, title and `N filings · watch` but never the sector the node names, although the API already sends it (`src/routes/opportunities.js:33`, unused in `tape-row.js:10–25`).
4. n4 — the `#/ranked` third column is headed `days quiet` (`opportunities.js:78`) and its cap directly beneath still reads `days public` (`opportunities.js:57`), two names stacked over one column.
5. n2.3 — the new map links measure 32px tall at 390 (`.map a { min-height: 32px }`, `styles.css:543`) against `DESIGN.md:35`'s ≥40px target floor; the row's `watch` and `tick` links inherit 13px and 15px hit heights.
6. n6.2 — the probe walks no `#/` and holds no expected text for `#/actor/:id` or `#/ledger` (`ui-probe.js:24–30`, `EXPECT` 31–45), so a 404 on either alias, or on the root, still exits 0; the `opportunities` expectation is only the word `ranked`, which the home header count also prints.

## Untestable

- First-time human comprehension and whether the doors read as doors; no human playthrough this round.
- Screen-reader output for the score: `.aix`'s `aria-label` says "Asymmetry index 92 of 100, critical" (`ui.js:150`) while the visible band says `strongest`, so the two voices may be heard in sequence; not exercised with a reader.
- Real touch behaviour at 390; only headless geometry was measured.
- The home empty and failed states are not in the probe matrix. Both were driven by hand (blocked `/api/v1/opportunities*` → "Could not load / Failed to fetch / Retry" with the sentence and map intact; a fresh live DB → "Nothing ranks yet" with the sentence, doors, map and the `pnpm ingest` tail) and are honest, but the empty-state demo branch would say "check the filing inbox for rejected documents" on a demo desk, which has no ingest.
- Night-theme rendering beyond the probe's text and overflow checks: no vision on this route, so contrast and hairline weight in night were not seen.
