# Design direction — the asymmetry desk as a research paper

Status: accepted 2026-12-10. Normative for the UI overhaul.

## Idea

FarOut is a research desk that publishes a daily front page and dossiers, not an instrument panel. The interface should feel like a serious memo on good paper: a masthead, a standfirst, ranked evidence, margin sources. Density is a feature; ornament is not.

## Rules

1. **No sidebar.** A masthead across the top carries wordmark, sections, search, theme and alerts.
2. **One standfirst per page.** Everything else is a label, a tooltip, a glossary link or an empty state. No repeated helper paragraphs.
3. **Day is default.** A visible toggle switches to night and persists. The theme is applied before first paint.
4. **Tables over cards.** Rows for scanning, memo entries only at the top of the front page.
5. **Provenance lives in the margin** of a dossier, and inline behind a toggle elsewhere.
6. **Serif for voice, sans for controls, mono for data.** Three families, strict roles.
7. **Hairlines, not shadows.** Rules separate; no rounded card stacks, no gradients.
8. **Numbers are typographic.** AIX is a large serif numeral with a thin bar, not a dial.
9. **Quiet colour.** Oxblood accent, brass highlights, green/red only for direction.
10. **Motion is optional.** Short fades only; respect reduced motion.

## Tokens

Day: paper `#f5f1e8`, ink `#171512`, muted `#6a6156`, rule `#d8cfbe`, accent `#7c2d20`, brass `#8f651f`, bull `#2c664b`, bear `#a13a2c`.

Night: ink `#14120f`, paper `#ece6d8`, muted `#a49a8b`, rule `#3a332a`, accent `#d0755f`, brass `#d3a55c`, bull `#82c39d`, bear `#e1907f`.

Type: display/body serif stack (Iowan Old Style, Palatino, Georgia); controls and labels sans (system UI); data mono (Cascadia, SF Mono, Consolas). Display 40–56px, deck 20–24px, body 16–17px, labels 10–11px uppercase letterspaced, data 12–13px tabular.

Layout: masthead sticky, double hairline beneath. Content max 1180px, page gutters. Dossier margin 230px on wide screens, below content under 900px. Tables become definition rows under 640px.

## Shell

Row one: `FAROUT` wordmark (serif, tight), theme toggle (text `Day`/`Night`), alerts count, API. Search as an underlined field labelled by placeholder. Row two: section links, small caps, `aria-current` underlined in accent. Meta strip under the masthead for universe, ingest health, price freshness, as-of, methodology.

## Pages

- **Front page:** standfirst, top three as memo entries (rank, headline, issuer, facts, AIX numeral), then the ranked index table. Filters are inline text toggles and bare selects.
- **Dossier:** document. Eyebrow, headline, one standfirst, score summary band, numbered exhibits with source lines in the margin, counter-exhibits, notes form, margin panel with watch, brief copy and raw JSON.
- **Signals, actors, watchlist, alerts, filings, ledger:** dense tables with expandable detail; ledger keeps its verdict and health blocks but as figures and a table.
- **Methodology, API, about:** running prose with code blocks; no cards.
- **Demo/live:** a compact flag in the meta strip, never a banner shouting.

## Copy

Sentence case. Section hints become `title` attributes. Keep tested nouns (`Equal weight`, `Forward paper ledger`, `Success read`, `Ingest health`, `Paper · equal weight`) so existing SPA assertions survive where practical; update assertions where markup truly changes.

## Accessibility

Contrast ≥ 4.5:1 for body, visible focus, table headers with `scope`, toggle buttons with `aria-pressed`, theme toggle `aria-pressed`, skip link, reduced-motion media query, no colour-only direction.

## Non-goals

Charts beyond the existing sparkline, icon sets, dark-only design, print stylesheet (later), animation library, framework, sidebar return.
