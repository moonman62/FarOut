# 03: Form 4 parser and filing inbox

**What to build:** Parse raw Form 4 XML into signal rows — or a typed rejection — for non-derivative `P` and `S` rows. Every fetched filing lands in a local inbox with parse state, so silence is explainable. One row per transaction, all owners retained, first owner the lead actor, plan and late flags recorded, provenance linking the accession and raw XML.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A recorded filing parses into one signal per non-derivative `P`/`S` row with a stable row key.
- [ ] Only non-derivative rows count; a filing with an exercise plus a sale produces one sale signal, not two.
- [ ] Joint filings keep every owner but produce one signal with the first owner as lead.
- [ ] Flagged 10b5-1 sales classify as plan exits; late filings are flagged, not dropped; missing flags are tolerated.
- [ ] Malformed XML, absent XML and unknown codes produce typed rejections with reasons in the inbox.
- [ ] Provenance includes accession, table, row index and a filing URL, and the inbox page shows state.
- [ ] Parsing needs no network and covers pre-2023 schema shapes.
