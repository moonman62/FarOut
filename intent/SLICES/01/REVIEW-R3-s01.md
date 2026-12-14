# Review R3 — slice 01
Reviewer: slice-reviewer · Date: 2026-12-14 · Artifact at: working tree, uncommitted (HEAD 9462759) · Played: n/a (agent probe and measurements only, no human playthrough)
**Verdict: pass**

R2's single fail and its three notes are closed. The footer reference links now measure 40px at 390 across all six (`#/nope`, measured 40 ×6, no overflow; 16px at 1440 where the mobile floor does not apply), the shell comment is rewritten, dead `.axis-cap` is gone, and the sentence is now `h1.lede` with no visual change: computed at 390 it is still 24px/500/26.88px with 24px top margin, box x=14 y=256 h=108, doors still at y=390; at 1440 it is 30px, 34px margin, 34ch cap (684px), y=123 with doors at y=216 — identical geometry to R2, and the outline is now `H1, H2, H3, H3, H3` instead of opening at H2.

## Purpose fit

Holds. `#/` gives the one sentence, three question-shaped doors, the three strongest names with their sourced titles, sectors and scores, then the map. The reason line wraps (`styles.css:460`; a 150-character injected title wrapped to 78px with no ellipsis or overflow), so nothing about why a name ranks is hover-only. At 390 the sentence (y=256) and all three doors (y=390–477) sit on the first screen. The empty live desk keeps the sentence, doors, map and footer and says "Nothing ranks yet" with the `pnpm ingest` tail; a blocked `/api/v1/opportunities*` gives "Could not load / Failed to fetch / Retry" with zero console logs and the page still navigable via map and footer.

## Qualities

- **The first screen answers "what is this and where do I start" without a tour** — holds. The sentence is now the page's `h1` and still the only body copy; three doors with plain sublines; no dismissable layer.
- **Every destination reachable in at most one click from the front door and from the footer of any page** — holds. Home's map carries all ten static destinations and the footer all five in demo and live; the 404 page carries the same five plus `Methodology` (6 footer links, measured). Header nav is 40px, doors 44px, map and row controls 40px, footer 40px at 390.
- **A stranger never meets an unexplained measure; a regular never loses one** — holds at the level slice 01 owes. Both pages head the third column `how long it stayed quiet` and spell the axis `informed / accepted / now`; `signal score`, `move since public` and the band word name the rest. Filters, bar, drift and evidence remain on `#/ranked`.
- **The desk's own coinages are gone; the market's terms kept and glossed at first use** — holds on the slice's surface: no `Tape`, `Signals`, `Actors`, `Ledger`, `Dossier` in the shell, home, 404 or errors; router titles are the plain names. `AIX` remains only in the footer disclaimer for 02.
- **The measured-tape grammar holds on the front door** — holds. Computed on `.lede` (now `h1`), `.door`, `.map`, `.sector`, `.table`: `border-radius: 0px`, `box-shadow: none`, transparent backgrounds; colour only on data (cobalt tickers, ember critical score, green/red drift, ash labels). The `h1` adds semantics, not a headline treatment.
- **Nothing is explained in a tooltip** — holds. The row's `title=` repeats a visible value; glosses live in the header slot.

## Non-goals

- **Not a tutorial** — holds. No tour, coach mark, tip bubble or first-run overlay.
- **Not a simplified desk** — holds. Lens toggles, tier/direction/sort selects, full axis, score with bar, drift and evidence all stay on the ranked page.
- **Not a second design language** — holds. No card, radius, shadow or hero; the sentence stays 30px/34ch and `DESIGN.md:13–16` stops the exemption at it. The `h1` changes nothing visually (measured).
- **Not a rebrand of the API** — holds. `public/api.js` untouched; only the `dossier_url` string moved to `#/company/…`.
- **Not a charting surface** — holds. No sparkline, no price chart; the axis is the only graphic.
- **Not mobile-first** — holds. Desktop base rules; the 40px footer rule sits inside the 860px query.

## Contract

- `pnpm check` — passes: 809 tests, 0 fail, syntax clean.
- `pnpm ui:probe` — passes: 116 screenshots over 29 routes × 2 themes × 2 widths, no console error, no blank, no overflow.
- Layout order — sentence, doors, three names, map. Holds.
- Front door rows (n1.1) — strongest three with sourced title, sector, axis with its words, score and band word, each name to `#/company/…`. Holds.
- Five primary links plus the wordmark as Home — holds.
- Footer navigation — five reference destinations in the footer nav on every rendered route, 404 included; 40px targets at 390; boxes stack without overlap (nav block 84px, notes, then `Methodology` at 40px).
- Route renames and aliases — `#/` and `#/home` both render home; all seven retired hashes land on their view (peeked `#/signals`, `#/actors`, `#/issuer/VST`, `#/methodology`, `#/opportunities`, `#/ledger`, `#/actor/pol-raman`). No stale canonical hash in `public/` or `src/`.
- Done test, probe line — holds, root and 404 included.
- Done test, "the footer carries all five reference destinations on a page that is not home" — holds in demo and live, and on the 404.
- Craft — heading order is now valid (`H1 → H2 → H3`); focus and skip link still work; no overflow at either width on any probed route.

## Fails

None.

## Untestable

- First-time human comprehension and whether the doors read as doors; no human playthrough this round, so this is an agent verdict.
- Screen-reader output: the axis is `role="img"` with its labels `aria-hidden`, and the score's `aria-label` says the tier id `critical` beside the visible `strongest`; not exercised with a reader.
- Real touch at 390; only headless geometry.
- Night-theme appearance beyond the probe's text and overflow checks.
- The empty and failed home states remain outside the probe matrix (both were driven by hand, as above).

## Notes, not fails

- `styles.css:438` closes `.lede` and opens `.door-row` on one line (`}.door-row {`) — cosmetic only.
- The ranked page still has no `h1` and no headings at all (pre-existing, not this slice).
- The footer lists `How it works` and `Methodology` as two names for `#/how-it-works` until slice 03 splits the pages.
