Status: ready-for-agent
Blocked by: none

# The dossier read sequence

## What

`src/dossier.js` asks the persistence seam for about a dozen statements in order, so the use case lives
in the caller and the interface is the schema. The ranked tape got its named read; the dossier did not.

## Scope

- One `readDossierInputs(db, ticker, now)` in `src/reads.js` returning the raw inputs the builder needs:
  issuer, mode, signals, notes, history, evidence run and the live-shape counters.
- `buildDossier` keeps the assembly and the brief; it stops touching the seam itself.
- No payload shape change. The dossier tests are the contract.

## Out of scope

- Splitting `repo.js` into modules. That is a later candidate; this ticket only stops one caller from
  composing statements.
- Any change to scoring, cohorts or the brief's wording.

## Acceptance

- `buildDossier` contains no `repo.js` import except through `reads.js`.
- The existing dossier and API suites pass unchanged.
- An empty ticker still answers null, and a contract dossier still carries its physical block.

## Live run

Required: `pnpm api:probe`-free — one `pnpm smoke` and one dossier fetch against the live desk, with the
payload diffed against the pre-ticket shape.
