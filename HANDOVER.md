# Handover

Written 2026-12-15 for the next agent. Read this before touching anything, then `AGENTS.md`, then the
docs it names. It is honest about what is unfinished; nothing here is a suggestion.

## What this is

A local research desk for US equities built on **information asymmetry**: insider filings, congressional
disclosures, exchange positioning and depository physicals, each scored by how long the information sat
private before it became public. One Node process, one SQLite file, a no-build ESM SPA, and a JSON API
that the UI itself uses. Zero frameworks, one dependency (`pdfjs-dist`), no cloud account.

It is **not** investment advice and the interface must keep saying so (`AGENTS.md`, Local rules).

## Where it stands

- `main` is at `533a3da` and pushed. Working tree is clean as of this file.
- **Nothing is running.** Port 8787 is free. The live desk reads `data/live.db` (844 names ranked when
  this was written, 515 active universe, 66 documents still awaiting OCR, 66 unresolved filers queued).
  `data/farout.db` is the separate demo database.
- The desk is mid-build on a **reachable-desk** pass: the front door, plainer navigation, plainer
  vocabulary. Slice 01 (front door, five primary links, footer navigation, route aliases) is merged.
  Slices 02 and 03 are planned and not started.
- **A human has not yet played the front door.** Slice 01 passed review R3, but `Played: n/a` and the
  user was asked to look and never reported. Treat slice 01 as verified by probe, unverified by eye.

## Read these first

| File | Why |
|---|---|
| `AGENTS.md` | Run commands, layout rules, conventions, local rules. Binding. |
| `docs/DESIGN.md` | Normative interface direction (measured tape) and the one sentence exception. |
| `GLOSSARY.md` | Normative terms, and the on-screen word for each. |
| `intent/` | `INTENT.md`, `STRUCTURE.md`, `SLICES.md`, `ASSUMPTIONS.md`, `SLICES/01/` — the source of truth for the current build. |
| `docs/RUNBOOK.md`, `docs/live/backfill.md` | Recovery, go-live order, ingest semantics. |
| `docs/adr/` | Decisions already taken; do not re-litigate without an ADR. |

## Open work, in order

1. `.scratch/ocr-scans/issues/02-asset-identity.md` — OCR rows land without a ticker; join the fragmented
   asset lines and resolve them. 66 scans are waiting.
2. `.scratch/stability/issues/01-dossier-read.md` — move the dossier's dozen statements out of
   `src/dossier.js` into one `readDossierInputs` in `src/reads.js`.
3. `intent/SLICES.md` slices 02 (the words: header glosses, band words, footer labels, remaining
   coinages elsewhere in the UI) and 03 (company-page sentence, `How it works`, empty and failed voice).
   Both are outlined there and neither has a brief or a mock yet. Slice 02 is next.
4. Owed, unticketed: the 60-day ledger read, and the twelve-month FINRA backfill.

`intent/ASSUMPTIONS.md` holds three guesses (A01 the front-door sentence, A02 three strong names,
A03 the word "Latest"). They stay open until the user reacts.

## How work is gated here

- **The user gates ideas, not technique.** They say yes or no to a plan; the technical choices are the
  agent's and are self-answered. Do not ask which implementation to use.
- A build with any taste ambiguity runs the `build-loop` skill first: `intent/` before code, mocks
  before a slice, review by an agent that did not build before any reveal. If the harness has no
  skills, follow the files in `intent/` directly — they hold the same sequence and survive the tooling.
- Structural passes get a review gate: an agent that did not build reads the diff, and the verdict is
  written to a file **before** anything is fixed.
- Tickets live in `.scratch/<feature>/issues/NN-*.md` and carry a `Status:` line. `/clear` runs between
  tickets.
- `pnpm check` must pass before every commit; the pre-commit hook enforces it. Do not commit with
  `--no-verify`.

## Traps that bite silently

- **Encoding.** Write files with the write/edit tools. `Set-Content -Encoding utf8` adds a BOM, and
  `Get-Content`/`Set-Content` round-trips UTF-8 into cp1252 mojibake. If a file was touched that way,
  `node scripts/unmojibake.mjs <file>` reverses one round. `-replace` does not expand backticks.
- **PowerShell has no heredoc.** `git commit << 'MSG'` fails; write the message to a file and use `-F`.
- **Smart quotes are quote characters** to PowerShell's parser. Prefer script files over `node -e` with
  curly quotes.
- `ALTER TABLE … DROP COLUMN` fails when the column sits under an inline `CHECK`; `subject_class` is
  app-side only for that reason.
- `at.Report_Date_as_YYYY-MM-DD` parses as subtraction; always bracket it.
- `src/repo.js` owns every statement. A script that keeps its own SQL fails `scripts/check-syntax.js`;
  the seeder and the e2e inspector are the only exemptions.
- The CME host 403s this machine by egress IP. Transport falls back to Wayback with a four-day freshness
  bound and two 429 retries. CFTC serves directly. Do not "fix" the 403.
- The databases are not in git: `data/live.db` for the live desk, `data/farout.db` for demo, chosen by
  `FAROUT_MODE`. `pnpm seed` rewrites the demo file only; never point demo tooling at the live one.
- The remote only pushes with the token already embedded in `origin`; leave the URL alone.
- A background server outlives the job list after a session restart and squats port 8787. Check
  `Get-NetTCPConnection -LocalPort 8787` before `pnpm start`.

## What the desk does and does not prove

- `pnpm check` — 809 tests, syntax, encoding and SQL placement. The real gate.
- `pnpm ui:probe` — 29 routes, both themes, 1440 and 390, fails on console error, blank page, overflow
  and missing expected text. It is screenshot-only; the model route has no vision, so review computes
  geometry rather than looking. `scripts/peek.mjs <url> [width]` and `scripts/mock-check.mjs <file…>`
  print overflow, target heights and page text for hand checks.
- `pnpm doctor` — read-only go-live checks. It warns on the unresolved filer queue; that warning is real,
  not noise.
- `pnpm api:probe` does not exist; use `pnpm smoke` plus a real fetch.
- Nothing proves a human understands the page. Ask for the playthrough.
- `intent/` validates: `node <build-loop skill>/scripts/validate-intent.mjs intent/ --strict`. Re-run it
  after touching `STRUCTURE.md` and redraw the canvas with the same script's sibling `canvas.mjs`.

## Known loose ends

- `How it works` and `Methodology` are two names for one destination until slice 03.
- The night theme has never been seen by a human, only measured.
- `.scratch/review/*.mjs` and `scripts/peek.mjs`, `scripts/mock-check.mjs` are throwaway review helpers,
  not wired into `package.json`.
- Placeholder contact `dev@farout.local`; `pnpm contact --email=` fixes it before any live ingest.
- Unverified money-shaped assumptions: A01–A03 above.

## First three moves

1. `pnpm check` and `pnpm ui:probe` on a clean tree; both must pass before you believe anything.
2. Open the desk (`pnpm start`, then `http://127.0.0.1:8787/#/home`) and ask the user to play the
   front door if they have not — the build is waiting on that reaction before slice 02.
3. Take the next ticket or slice 02 from the list above, mock first.
