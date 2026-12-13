# 03: House index discovery

**What to build:** One daily fetch of the House financial-disclosure index for the current year, filtered to `P` originals for current members and unseen DocIDs. A per-source cursor, a dry-run list, and fail-closed behaviour on a bad index.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] One index request per run, paced and attributed with the contact User-Agent.
- [ ] Only `P` rows for current members and DocIDs past the cursor become candidates.
- [ ] A dry run reports candidate counts and fetches no PDF.
- [ ] An empty, truncated or malformed index fails without advancing the cursor.
- [ ] Candidates carry DocID, filer name/state, filing date and year as external identity.
