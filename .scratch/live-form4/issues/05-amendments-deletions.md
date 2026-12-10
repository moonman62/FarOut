# 05: Amendment supersession and deletion tolerance

**What to build:** When a Form 4/A arrives, the rows it restates or withdraws stop counting. The original is retained and points at its superseder. A previously seen accession that later 403s or 404s does not crash a run.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] A 4/A matching original submission date, period, owner and rows supersedes those rows; originals keep a `superseded_by` pointer.
- [ ] A restated-only amendment leaves an identical signal count; a withdrawing amendment removes rows from the index.
- [ ] Scoring and the ledger build only from the newest non-superseded document.
- [ ] Re-fetching an accession that now 403/404s records a tolerated deletion without failing the run.
- [ ] The inbox shows an amended marker and both accessions.
- [ ] Original plus amendment never sum into extra conviction.
