# 04: OCC client and spot

**What to build:** Per-symbol OCC put/call volume and contract open interest after the close at 1 req/s, cached raw JSON, with spot from the price cache. Fail typed on a missing or thin symbol.

**Blocked by:** 01

**Status:** resolved

- [x] Volume and series open interest are fetched for universe symbols after the close.
- [x] Raw JSON is cached by symbol and day; a rerun reuses it.
- [x] Spot comes from the existing bar cache and missing spot degrades to volume-only.
- [x] A 404 or malformed body is typed and the pass continues.
- [x] A read-only `occ:probe` validates one symbol.

## Comments

`occ-options` pulls the prior completed session for every active universe symbol through a paced
transport (three requests per symbol, one second apart) and caches the raw JSON under
`data/occ-cache/<report-date>/<SYMBOL>.json`; a rerun reuses it and a rerun of the same day leaves one
`occ_observations` row. The aggregate keeps call/put volume by account type, every series with both
sides' open interest, and the report session's cached close when one exists. No signal row is emitted
yet: ticket 05 classifies. A `404`, a malformed body and a thin symbol are typed inbox rejections and
the pass continues. Bumped the live methodology to `aix-4` (ADR-0010) for the descriptor-driven
`ratio_tiers` model, 8-day half-life and the `corroborated_or_high` book gate; ticket 02 had not
landed, so there is nothing to reconcile yet. Proven in `test/occ-source.test.js`,
`test/positioning-methodology.test.js` and the read-only `pnpm occ:probe`.

## Merge reconciliation

Merged into `integration/positioning` after ticket 02. Both branches had made the same AIX-4 bump,
so the merge kept one bump and reconciled it rather than stacking two:

- One `aix-4`: the config bump, `POSITIONING_BOOK_AIX` and the `ratio_tiers` fallback are shared;
  `AIX4_KINDS` is the single live table (`AIX3_KINDS` is now the inherited table only).
- The edges stay per descriptor because their unit differs: FINRA `[1.5, 2, 3, 4]` against its 20%
  statutory threshold, options `[4, 6, 8, 12]` against the 20-day median.
- The two parallel ADR-0010 files were folded into one `docs/adr/0010-aix-4-positioning.md`.
- Both probe scripts, both transports and both source registrations now coexist; the source-health
  test expects all four sources.
