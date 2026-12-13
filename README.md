# FarOut

**The asymmetry desk.** A local information platform that ranks US equities by *who knew what before the market did* — not by chart patterns.

Prices are the last place information shows up. FarOut scores the gap between an informed act and consensus: insider and congressional trades, 13F conviction changes, filing-language diffs, short-interest and options positioning. Every claim carries a source, a lag and an expiry. Humans get a research desk; agents get the same data as JSON.

> v0.2 live mode: a nightly, polite EDGAR Form 4, House Clerk PTR, FINRA short-interest and OCC options ingest on a committed ~500-name universe, scored by AIX-4 and measured by a pre-registered paper ledger. A synthetic demo desk stays one env var away. Not investment advice.

## Quick start

Requires Node â‰¥ 22.5 (built-in `node:sqlite`) and `pnpm install` for the one pinned dependency
(`pdfjs-dist`, isolated behind `src/document-text.js`). No cloud account.

```bash
pnpm start          # live desk (data/live.db), http://127.0.0.1:8787
pnpm seed           # optional: fill the fixture desk
FAROUT_MODE=demo pnpm start   # demo desk (data/farout.db) after seeding
pnpm test           # scoring invariants, API contract, seed integrity, live-mode foundation
```

The server binds loopback, generates an API key at `data/api-key.txt`, and shows it on the **API** page.

### Sources and modes

`FAROUT_MODE` selects the database and the banner. Unset means `live`, which owns `data/live.db`.
`FAROUT_MODE=demo` selects the synthetic fixture desk in `data/farout.db`; the two never share rows.

```bash
# PowerShell
$env:FAROUT_MODE="demo"; pnpm start   # fixture desk

# bash
FAROUT_MODE=demo pnpm start
```

A fresh live desk starts empty on purpose and points you at `pnpm ingest`. `pnpm seed` always targets the demo database unless `FAROUT_DB` is set explicitly. Every payload carries `source`, `as_of` and `demo`, all read from database metadata.

Before the first ingest, set the one contact EDGAR requires and resolve the committed universe and
watchlist to CIKs:

```bash
pnpm contact --email="you@example.com"   # the one SEC identity; ingest refuses while unset
pnpm universe:dry   # validate and report; writes nothing
pnpm universe       # write, and mark vanished names delisted
```

Then run the nightly pass by hand, or dry-run it first:

```bash
pnpm ingest:dry     # list what would be fetched; writes nothing (no prices, no ledger)
pnpm ingest         # fetch, parse and store new Form 4s and House PTRs for the active universe + watchlist
```

The House source is the first non-EDGAR adapter: the source contract and its access policy are in
`docs/SOURCES.md`. House discovery is one index request per run, PDFs are paced at 1 req/s and
encrypted/scanned reports fail typed in the inbox rather than silently.

The short-interest float gate needs a denominator. There is no paid float feed, so the desk uses the
SEC cover-page share count as a documented proxy — refreshed monthly, cached for 30 days and
resumable, never a silent zero:

```bash
pnpm floats --limit 25   # a bounded pass; an interrupted run resumes from the stale list
pnpm floats              # refresh every active CIK older than 30 days
```

Before go-live, calibrate role priors and half-lives against twelve months of history. The backfill
is calibration only: it creates no ledger pick or cohort.

```bash
pnpm backfill:dry     # count the history years/pages it would walk; stores nothing
pnpm backfill         # store calibration rows, resumable at the unfinished page
pnpm backfill:report  # read role evidence and every recorded bias, no network
```

See `docs/live/backfill.md` for the procedure and the biases, and `GET /api/v1/calibration` for the
same read over the API.

Install the unattended path on Windows, then let it run:

```bash
pnpm schedule       # register the nightly task at 23:30 New York, windowless, rot. log
pnpm schedule:show  # inspect it; pnpm schedule:unregister removes it
```

The nightly task logs to a rotating `data/logs/ingest.log`; the masthead meta strip shows the last run's
health. `docs/RUNBOOK.md` covers throttle recovery, rejections, unpriced days, `partial` nights,
the success verdict and stopping the task.

The desk is a measured tape: a bright field, one latency axis per row, semantic data colour, day default with a saved night toggle. The direction is normative in `docs/DESIGN.md`.

Live desk after the first full 515-name ingest (2026-12-10):

![Live tape, day](shots/ui/app-live-front.png)

![Live tape, night](shots/ui/app-live-night.png)

## What is here

- **Opportunities** — AIX-ranked issuers, filtered by lens, tier and direction.
- **Issuer dossier** — document layout, score components, evidence with margin sources, counter-signals, price drift, desk notes, and a copyable agent brief with explicit unknowns.
- **Signals** — the raw sourced feed.
- **Actors** — insider/fund/politician reliability leaderboard.
- **Watchlist and alerts** — local tracking; new high-strength signals raise alerts.
- **Methodology** — the entire formula, half-lives and known limits.
- **Agent API** — same contract as the UI, OpenAPI schema, `llms.txt`, per-issuer briefs.
- **Day and night** — day by default, a persisted toggle, no flash of wrong theme.

## Why asymmetry

| Conventional desk | FarOut |
|---|---|
| What did the price do? | Who acted before the market, and when? |
| Indicators and patterns | Disclosure lag, corroboration, crowding |
| Implicit forecast | Sourced evidence plus an expiry |
| Human-only charts | Identical JSON for humans and agents |
| Composite black box | Bounded, monotone, reported components |

Read `docs/VISION.md` for the argument and `docs/SCORING.md` for the model.

## The score

AIX (0–100) weights signal strength by source quality and actor alpha, decays by per-kind half-life, rewards lag and independent corroboration, and penalises crowding and realized price drift. Every payload carries `components`, `reasons` and a `methodology_version`: `aix-4` on the live desk (strength and crowding derived from the filing, congressional strength from the reported amount band plus committee fit, and structural positioning strength from a threshold multiple), `aix-1` on demo. Signals older than three half-lives drop out of the index but remain visible, and an unpriced live signal stays in history without touching AIX.

## API in one screen

```bash
KEY=$(cat data/api-key.txt)
curl -s "http://127.0.0.1:8787/api/v1/opportunities?min_aix=58" -H "X-API-Key: $KEY"
curl -s "http://127.0.0.1:8787/api/v1/issuers/VST/brief" -H "X-API-Key: $KEY" | jq '{thesis, unknowns}'
```

Full contract: `docs/API.md`, `/openapi.json`, `/llms.txt`. Auth is the local key; bootstrap is loopback-only. Rate limit 120/min.

![Live issuer dossier](shots/ui/app-live-dossier.png)

## Layout

```
src/            server, router, repo (application SQL), scoring, dossier, auth
src/db.js       connection, DDL application, additive migrations (schema SQL)
src/routes/     thin HTTP surfaces
public/         no-build ESM SPA
scripts/seed.js deterministic fixtures
scripts/universe.js committed universe -> CIK refresh, dry-run capable
scripts/backfill.js twelve-month calibration backfill, dry-run and report capable
scripts/smoke.js end-to-end check
test/           node:test suites
docs/           vision, glossary, scoring, data contract, source contract, ADRs
```

One pinned runtime dependency: `pdfjs-dist`, imported only by `src/document-text.js` so it can be
swapped for Poppler later. Everything else is Node built-ins. See `docs/ARCHITECTURE.md`,
`docs/SOURCES.md` and the ADRs (ADR-0009 supersedes ADR-0001's zero-dependency clause).

## Limits

No execution, no intraday ticks, no learned ranker. v0.2 is live mode on a bounded ~500-name universe fed by EDGAR Form 4 and House Clerk PTRs, with FINRA short interest and OCC options as the structural positioning lens; the demo desk is a synthetic 26-issuer fixture set kept for reference. Scores compare only within a universe, and crowding is authored only on the demo desk. Adapter contract and honesty rules are in `docs/SOURCES.md` and `docs/DATA.md`.

## License

MIT. Live data is fetched from public primary sources; verify it before risking capital.

