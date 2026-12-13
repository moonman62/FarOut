# 07: Positioning surfaces

**What to build:** The positioning lens on the wire and dossier with settlement date, publication date, ratio, days-to-cover and attribution, and agent fields for each.

**Blocked by:** 05

**Status:** resolved

- [x] The wire filters and renders positioning signals with dates and ratio.
- [x] The dossier shows the positioning evidence and attribution.
- [x] Agent payloads carry publication and settlement dates, ratio and DTC.
- [x] Source health distinguishes FINRA and OCC.

## Comments

The signal mapping now carries `days_to_cover_state` (`reported`, `sentinel`, `unavailable`) and
`attribution` (the `source_ref`) beside the stored dates and ratio. The brief adds a compact
`positioning[]` list and repeats the same fields on `provenance[]`, with a fact sentence that names
publication and session apart and says `days to cover unavailable` for OCC. `since` filters the
publication day, falling back to observation only for non-structural rows.

`positioningMeta` in `public/ui.js` is the one renderer for the wire and the dossier: published and
settlement/report session as separate fields, the ratio as its own figure, the cover state and the
`source_ref` link. Title and detail keep the prose, so the meta line is data rather than a repeated
sentence. The signals page shows a source-health line for FINRA and OCC when the positioning lens is
selected; the rail and ledger strip already read the same per-source payload. Demo positioning rows
carry the structural fields so the probe exercises the surfaces.

Proven in `test/positioning-surfaces.test.js`; full suite, smoke and the 390/1440 day and night UI
probe stay green.
