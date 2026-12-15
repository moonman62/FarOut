# Structure — reachable desk

The tree, as proposed and corrected. `◼` settled · `◻` frontier · `✕` vetoed. Regenerate the canvas after each change; vetoes arrive in chat.

Profile: `looks`. Quality axis: deliberate and distinct, and legible to someone who is not a professional. Verification: real-size screenshot plus a read-through by someone who has never seen the desk.

The ask: a stranger with no market vocabulary should be able to arrive, understand what they are looking at, and find a way in — without a tutorial layer over the data. Plus a home page and a navigation that has a shape.

Sources used: GOV.UK clear language (keep technical terms, explain at first use) · ONS plain language (in-text explanation or one glossary) · Pencil & Paper dashboard patterns (unexplained data and unspent acronyms are the commonest failure) · NN/g progressive disclosure (hidden navigation nearly halves discoverability).

## n1 · Front door · page · ◼ settled

state: settled
read: The current default route is the ranked table, so the first screen is the most technical artefact on the desk; a front door has to be a page, not a modal or a first-run overlay [conv] · A front door earns the "friendlier" ask only if it opens on live state: a page that explains the desk in the abstract is a brochure and the reader still does not know what is happening today [guess] · `DESIGN.md` rule 1 forbids copy on data pages, so the front door must be written as an exception that is amended into the direction, not smuggled in [conv] · Prior art for the pattern (Bloomberg's terminal help screen, Koyfin's dashboard) is all either a menu or a widget board, and neither is this desk's voice [conv]
source: GOV.UK clear language (explain a term at first use); docs/DESIGN.md rule 1
choices: live state first, doors second — risk: a quiet day reads as an empty product / doors first, state third — risk: it becomes a brochure / no page, doors on top of the tape — risk: the tape is still what a stranger meets
consequences: the front door is the one page where a sentence of human copy is legitimate; the amendment to `DESIGN.md` has to say exactly where the exemption stops.
decision: a front door page reads sentence, doors, then the three strongest names right now with their plain reason and score, then the map. `[user]` chose this order from the three mocks (B). The tape moves to `#/ranked` and is reached from the second nav link.

## n1.1 · The strongest three · component

state: settled
read: Three is the most a stranger will read before deciding; a full ten is the tape again [guess] · The row must lead with the company and a sentence, never the score alone [conv] · A click goes to the company page, which is the deep end; the door beside it goes to the full ranked list [conv]
source: intent/SLICES/01/MOCK/b.html, chosen at the mock card
choices: show `top_signal` verbatim / write a second, plainer sentence per row — risk: two voices for one fact
consequences: the reason line is the desk's existing sourced title, so the front door cannot drift from the wire.
decision: the row is company name, sector and the sourced title, then the score with its band word. Nothing is rewritten.

## n1.2 · The one sentence · copy

state: settled
read: The desk needs one line saying what it does, or the front door is a table with a good hairline [conv] · Long copy on this page contradicts "no tips everywhere" [guess] · The sentence must describe the mechanism, not sell a return [conv]
source: GOV.UK clear language; the three mocks
choices: one sentence above the strongest names / one sentence under the doors / a short paragraph
decision: one line, once, above the scores: that this desk ranks companies by what insiders, funds and exchange records reveal before the price moves. Under the doors the reader gets one link to the how-it-works page and nothing else. The exemption is exactly this line and that link.

## n1.3 · The doors · component

state: settled
read: Doors by question read better for a stranger than doors by desk section [guess] · Three doors is the ceiling before a door row becomes the nav again [conv] · The doors must match the five primary links, or the front door invents a second map [conv]
source: the three mocks; public/app.js NAV
choices: question-shaped doors (see what ranks today / read the latest disclosures / look up a company) / section-named doors — risk: the front door teaches nav names a reader then has to re-find
decision: three question-shaped doors: `what ranks today`, `what just became public`, `look up a company`. The first two point at the ranked list and the wire, the third focuses the header search and opens the full map beneath.

## n1.4 · Quiet day · state

state: settled
read: The live desk has 515 active issuers and will not be empty, but the demo clone and a first-run db are [conv] · A front door showing `0 ranked` with no explanation reads as broken [guess]
source: scripts/seed.js (demo fixtures); the live empty state in public/ui.js
decision: on an empty desk the same page keeps the sentence and the doors and says, in one line, that no filing has ranked yet and how to start the poll — the operator's `pnpm ingest` survives here because this is the one page a first run lands on.

## n2 · Navigation shape · structure · ◼ settled

state: settled
read: Ten flat links at the same weight make the reader choose with no model of either [conv] · The header already carries a wordmark, count, search, clock and theme toggle [conv] · Alerts has to stay visible because the unread dot is a state [guess] · Existing hashes are in a live desk's history, so renames need aliases, not a cut [conv]
source: NN/g, Progressive disclosure: hidden navigation costs discoverability
choices: five primary links, rest in the footer — risk: reference pages get buried / ten in three clusters — risk: still ten decisions / three links — risk: the desk feels like three rooms
consequences: the footer stops being a disclaimer strip and becomes real navigation; the front door carries the map so nothing is orphaned.
decision: five primary links — Ranked, Latest, Watchlist, Alerts, plus the wordmark as Home. Everything else is a footer link and a map block on the front door. No menu button.

## n2.1 · Footer as bottom navigation · structure

state: settled
read: NN/g's finding against hidden navigation says the second rank of links must be visible on every page, not behind a disclosure [conv] · The footer already exists and already holds the method link [conv]
source: NN/g, Progressive disclosure; public/ui.js footer
decision: footer gains Filing inbox, Track record, How it works, Agent API, About, in a left group; the disclaimer and the method version stay on the right.

## n2.2 · Renames and aliases · structure

state: settled
read: Hashes are pasted between the desk and chat, so breaking them is a rework, not a cleanup [conv] · A rename is a routing detail, and the API keeps its own paths [conv]
source: public/app.js ROUTES; scripts/ui-probe.js route list
decision: routes become `home`, `ranked`, `latest`, `company/:ticker`, `people`, `person/:id`, `track-record`, `how-it-works`. Old hashes resolve through an alias table in the router: `#/` and `#/opportunities` to ranked, `#/signals` to latest, `#/issuer/:t` to company, `#/actors`/`#/actor/:id` to people/person, `#/ledger` to track-record, `#/methodology` to how-it-works. `/api/v1/opportunities` and friends are untouched.

## n2.3 · The map · component

state: settled
read: A front door without the full list orphans the four reference pages [conv] · The map is also where a lost reader can be sent by the footer's Home link [guess]
source: intent/SLICES/01/MOCK/b.html
decision: under the doors, a compact three-column map of every destination, plain names, one line each. It sits below the fold.

## n3 · Language · vocabulary · ◼ settled

state: settled
read: **Research finding:** GOV.UK keeps technical terms and explains them on first use; the ONS asks for in-text explanation or a single glossary page; dashboard practice names unexplained data and unspent acronyms as the failure mode [conv] · The desk's own coinages — Tape, Actors, Ledger, Dossier — have no meaning outside this repo, so there is nothing to preserve [conv] · AIX, lens and tier each carry precision the API and the method depend on [conv] · `GLOSSARY.md` governs code names; the screen may say something kinder [conv]
source: GOV.UK clear language; ONS plain language; Pencil & Paper dashboard patterns
choices: replace the inventions and gloss the real terms — risk: two vocabularies / keep everything — risk: lost one click in / replace everything including AIX — risk: UI and API drift
consequences: page titles, `document.title`, the nav and the empty states move together; the API keeps its own names; `GLOSSARY.md` gains a "says on screen" column.
decision: inventions are replaced; real terms stay and are glossed at the first on-screen use; nothing is explained in a tooltip.

## n3.1 · Replacement table · vocabulary

state: settled
read: Each of these trades a coinage for a word a person already owns [conv] · `Signals` is jargon but its replacement must not claim more than the wire shows: the wire carries filings, physical prints and trades, so a `Latest` heading is honest where `News` would not be [guess]
source: GLOSSARY.md; the visible strings in public/views
decision: Tape to `Ranked`; Signals to `Latest`; Actors to `People`; Ledger to `Track record`; Dossier to `Company`; lens filter names stay, their group is relabelled `evidence`; the actor poster kicker keeps the role word.

## n3.2 · Gloss placement · vocabulary

state: settled
read: A gloss in the same slot as the term teaches at the moment of use; a tooltip hides it behind a hover a keyboard reader may never make [conv] · The first use is often a table header, which is a hard, narrow place [guess]
source: GOV.UK clear language, 'explain it the first time you use it'
decision: the term and its gloss share the slot: table header `signal score (AIX)`, axis header `how long it stayed quiet`, dossier field `signal score`, and on the how-it-works page every term gets a full sentence. Where a header would get too long, the gloss goes in the `axis-cap` line beneath it.

## n3.3 · Tier words · vocabulary

state: settled
read: The tier ids stay in the URL and the API, so the words are presentation only [conv] · `critical/high/watch/ambient` read as an alarm system to a stranger [guess]
source: public/ui.js tier helper; src/config.js TIERS
decision: on screen only: critical is `strongest`, high is `strong`, watch is `worth a look`, ambient is `faint`. Colour is unchanged, so the tiers still read at a glance.

## n4 · Plain reading of a row · component · ◼ settled

state: settled
read: The row carries the axis, the score, the drift and the lens at once [conv] · The axis is the signature and not the obstacle; the unexplained score and headers are [guess] · A "plain / measures" toggle doubles every table and the review surface with it [conv, NN/g on disclosure depth]
source: Pencil & Paper dashboard patterns; public/views/opportunities.js table head
flat: one row-level treatment; the forks are all inside the cells, nothing left to descend
choices: plain headers and a band word, number stays / gloss only on the front door / a toggle
consequences: the number stays visible, so regulars lose nothing and the band word is derived from the tier rather than a second vocabulary.
decision: headers glossed in place per n3.2; the band word rides under the score; the axis keeps `informed / accepted / now` with its cap saying `days quiet`; drift is headed `move since public`.

## n5 · Company page for a stranger · page · ◼ settled

state: settled
read: The page opens on a 112px name, a giant score and a giant lag figure with no sentence saying what the company did [conv] · The existing `signal` line is that sentence and it is sourced; the problem is hierarchy, not missing copy [guess] · Evidence, components and notes stay dense below for regulars [conv]
source: public/views/issuer.js poster
choices: a plain line above the scores — risk: duplication with the wire / replace the poster numbers — risk: loses the poster's force
consequences: the line has to survive an issuer with several signals; it quotes the strongest and counts the others.
decision: the poster gains the sourced signal line above the scores, at 16px, and the signal count says how many others sit beneath. The scores are relabelled `days quiet` and `signal score`.

## n5.1 · Several signals · copy

state: settled
read: A company can carry twenty signals; the poster cannot quote twenty [conv] · The strongest is what the ranking already surfaced [guess]
source: src/dossier.js signal list
decision: the line quotes the top signal, then `+ N more` in ash, linking to the evidence table anchor. No signal reads `no current signal`, which is a state, not a blank.

## n6 · What must not break · constraint · ◼ settled

state: settled
read: Colour stays data-only, no cards, radii or shadows [conv] · A rounded widget front door would split the desk in two [conv] · Sentence case, lowercase labels, no eyebrow labels survive [conv] · Empty and error states are where a stranger gives up and are currently written for the operator [conv]
source: docs/DESIGN.md rules 3-6
choices: keep the grammar including the front door — risk: no copy means no door / let the door break it — risk: two languages
consequences: the probe suite gains the new routes and keeps the theme and width matrix.
decision: the grammar holds everywhere. The front door is a measurement page with one sentence, not a card board.

## n6.1 · Empty and error voice · copy

state: settled
read: `Run pnpm ingest to poll EDGAR` is an instruction to the operator, not to a reader [conv] · Hiding the command loses the recovery path on a local desk where the reader often is the operator [guess]
source: public/ui.js empty() and liveEmpty()
decision: plain sentence first, command as a mono tail in ash. Same for a failed route: what failed, then retry.

## n6.2 · Probe coverage · constraint

state: settled
read: The probe walks every route at two themes and widths; a new route that is not in it is unverified [conv]
source: scripts/ui-probe.js
decision: `ui:probe` gains home, and keeps every renamed route under its new name plus the alias check.

## n7 · Explanation surfaces · page · ◼ settled

state: settled
read: `Methodology` is written for a scorer: formulas, thresholds, versions [conv] · A reader asking what a score means is served by neither About (purpose) nor Methodology (formula) [guess] · One page naming every term in plain words is the honest version of "no tips everywhere" [guess]
source: public/views/methodology.js; ONS plain language
choices: a plain how-it-works page beside methodology — risk: overlap / rewrite methodology — risk: the formula's reader loses the reference / a term list in every footer — risk: long footer
consequences: the front door and every gloss point at the same page.
decision: a `How it works` page: what the desk reads, what each number means, what it does not do. `Methodology` keeps the formula and is linked from it.

## n7.1 · Contents · page

state: settled
read: The page is the only place a definition may live in full, so it must be complete or the glosses point at nothing [conv]
source: GLOSSARY.md term set
decision: four sections in the desk's own words: what the desk looks for, what each score and column means, what a lens is and why four exist, and what the desk does not do. Every gloss links into its definition by anchor.

## n7.2 · Voice · copy

state: settled
read: Plain is not the same as casual; the desk's register is dry [conv] · A page written as reassurance reads as marketing next to the tape [guess]
source: the desk's register in public/views/about.js
decision: second person, present tense, short declaratives, no exclamation, no "simply".
