# 05: Member identity and committees

**What to build:** Resolve each filer to a bioguide identity through the official member list, carry chamber, state, district and committee assignments, and queue ambiguous or unmatched names for review. No fuzzy guessing reaches AIX.

**Blocked by:** 04

**Status:** resolved

- [x] Exact last/first/state/district matching resolves a member and stores the bioguide id.
- [x] Ambiguous and unmatched filers create an unresolved actor and an inbox queue row.
- [x] The official member list supplies committees and refreshes on demand.
- [x] Unresolved actors stay visible but out of AIX.
- [x] A manual resolution promotes the actor and re-evaluates the queued rows.

