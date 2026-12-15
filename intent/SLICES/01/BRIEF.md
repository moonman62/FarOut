# Slice 01 — the way in

- **Status:** done — R3 pass
- **Mock:** `SLICES/01/MOCK/` (chosen: `b` — sentence, doors, names, map; user choice)

## Goal

Land on `#/` and see what the desk is, where to go, and what is strongest right now; reach any section from the header or the footer; open every old hash.

## Covers

- `INTENT.md` Layout — the order of a first visit
- `INTENT.md` Mechanics — front door rows, five primary links, footer navigation, route renames and aliases
- `QUALITIES.md` — first screen answers what and where; every destination one click away
- Surface rows: the home page, the header, the footer, the router and its alias table

## Not here

- The words: nav labels beyond the rename already required, header glosses, band words. Slice 02.
- The company page's sentence, the `How it works` page, the empty-state voice rewrite. Slice 03.

## Done test

`pnpm ui:probe` walks `home`, every renamed route and every alias at both themes and widths with no console error and no overflow; the footer carries all five reference destinations on a page that is not home; `#/opportunities` lands on the ranked list.

Atomic: one pass — the route table, the front door and the footer land together and cannot be split and still be usable.

## Reaction

Kept as built. R1 and R2 failed on six navigation and craft points, all closed; R3 passed with no fails. Human playthrough still owed at the reveal.
