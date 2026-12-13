# 02: Source contract and descriptor

**What to build:** A source interface of discover and parse behind which each data source sits, plus a descriptor declaring provenance floor, lag kind, eligibility rule, reliability discount, expected move, cadence and allowed kinds. Scoring reads the descriptor.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A fake source implements discover/parse and runs through nightly and backfill without job edits.
- [ ] A descriptor is validated at registration; a missing or malformed field fails loudly.
- [ ] Scoring reads source properties only, with no source-id branch.
- [ ] Source id and provenance floor appear on stored signals.
- [ ] An empty discovery result stores nothing and leaves the cursor alone.
