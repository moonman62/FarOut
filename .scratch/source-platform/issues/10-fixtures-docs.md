# 10: Fixtures, health and docs

**What to build:** One realistic House filing fixture per state plus encrypted, scan, ambiguous, late and non-fit cases; per-source ingest health; API and runbook documentation for adding a source.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] Fixtures cover every parser state and every eligibility branch, all offline.
- [ ] Source health separates EDGAR and House failures in status and the desk.
- [ ] A House outage degrades only the House stage.
- [ ] Docs cover the source contract, descriptor fields and the House access policy.
- [ ] The full suite and UI probe stay green.
